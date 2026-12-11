import { isUtf8 } from "node:buffer";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";

import { Broker, DEFAULT_LIMITS, STREAM_LIMITS } from "./broker.js";
import { BlindDropError, LICENSE_LAPSED_MESSAGE, publicError, type ErrorCode } from "./errors.js";
import {
  brokerTools,
  createToolServer,
  errorResult,
  MAX_MCP_MESSAGE_BYTES,
  toolResult,
  type ConnectionRequestHandler,
  type ConnectionRequestInput,
  type ToolHandler
} from "./mcp.js";
import type { ConnectionMetadata, MemberRef } from "./types.js";

const DYNAMIC_PORT_MIN = 49_152;
const MAX_PORT = 65_535;

/**
 * A team host's limits on requests running at once on the agent listener,
 * replacing the single-user listener's one limit of four
 * (`STREAM_LIMITS.concurrency`): each member gets what one person gets today,
 * and the host takes several members at once, so one member running tests in
 * parallel cannot lock out the rest. The broker's own limit is raised to the
 * host limit (src/ui.ts).
 */
export const TEAM_MEMBER_CONCURRENCY = 4;
export const TEAM_HOST_CONCURRENCY = 32;

/**
 * A team member as the paid team host's admission function maps a presented
 * pass: a stable `id` and display `name`, both recorded in the activity log,
 * and `allow`, the connections it may use. `allow` absent means every
 * connection; an empty list means none.
 */
export interface TeamMember extends MemberRef {
  allow?: readonly string[];
}

/**
 * The admission function's answer for one presented pass: the member it
 * admits, or a refusal. A refused pass gets 403 `ACCESS_DENIED` before
 * anything else and is logged as a refusal record (at most
 * `REFUSAL_RECORDS_PER_MINUTE` a minute, the rest counted), naming the removed
 * member the pass belonged to when the function knows it (otherwise null).
 * When an active member is refused solely because the host's license has
 * lapsed, `reason: "license_lapsed"` selects the static lapsed-license message.
 */
export type TeamAdmission =
  | { member: TeamMember }
  | { refused: MemberRef | null; reason?: "license_lapsed" };

/** What the agent listener needs on a team host (src/ui.ts supplies it). */
export interface TeamListener {
  /** Called once per request that presents a credential, after the Host, Origin and header checks. */
  admit(pass: string): TeamAdmission;
  /** The one public authority a proxy or tunnel forwards, lower case; accepted in Host besides 127.0.0.1 on any port. */
  publicHost?: string;
  /** False while Agent access is off in the owner page: every member is refused, and nothing is logged. */
  accessOn(): boolean;
  /** Records a refused pass; it never fails the request. */
  refused(member: MemberRef | null): void;
}

/** The one status mapping for every static error code both listeners return. */
const ERROR_STATUS: Record<ErrorCode, number> = {
  INVALID_INPUT: 400,
  VAULT_EXISTS: 409,
  VAULT_NOT_FOUND: 404,
  VAULT_INVALID: 502,
  UNLOCK_FAILED: 401,
  SECRET_NOT_FOUND: 404,
  SECRET_INVALID: 502,
  SIGN_IN_REFUSED: 502,
  CONNECTION_NOT_FOUND: 404,
  ACCESS_DENIED: 403,
  UNSUPPORTED_OPERATION: 400,
  SESSION_EXPIRED: 410,
  SESSION_CLOSED: 410,
  VAULT_LOCKED: 423,
  DESTINATION_DENIED: 403,
  RESPONSE_BLOCKED: 502,
  RESPONSE_TOO_LARGE: 502,
  REQUEST_TOO_LARGE: 413,
  UNSUPPORTED_RESPONSE: 502,
  TIMEOUT: 504,
  UPSTREAM_ERROR: 502,
  BUSY: 429,
  HOST_UNREACHABLE: 503,
  PORT_UNAVAILABLE: 409,
  STORAGE_ERROR: 500,
  INPUT_UNAVAILABLE: 500,
  INTERNAL_ERROR: 502
};

export function errorStatus(code: ErrorCode): number {
  return ERROR_STATUS[code];
}

export interface HttpSession {
  token: string;
  mcpUrl: string;
  connections: Record<string, string>;
  expiresAt: number;
  closed: Promise<void>;
  close(): Promise<void>;
}

/**
 * What one agent request may use. A request keeps the access it arrived with
 * until it ends, whatever the listener authorizes afterwards.
 */
export interface AgentAccess {
  /** Serves the usable connections; absent while none is usable or nothing is served. */
  broker?: Broker;
  /** The connections the broker serves, which the SDK base-URL route accepts. */
  names: readonly string[];
  /** Each locked connection and the locked vaults it needs. */
  locked: ReadonlyMap<string, readonly string[]>;
  /** Credential-free listing items for the locked connections. */
  lockedItems: readonly ConnectionMetadata[];
  /** Every registered vault is locked: `list_connections` asks for the primary unlock. */
  primary: boolean;
  /**
   * Nothing is served: every tool call and SDK route answers this static error
   * and asks for nothing. `BUSY` while setup backup reads owner files; the
   * failure's code when access could not be computed.
   */
  unavailable?: ErrorCode;
  /** The token's and broker's expiry, which also bounds each request's timer. */
  expiresAt: number;
}

/** Records that an agent request asked for these locked vaults ([] for the primary unlock). */
export type UnlockAsk = (connection: string | null, vaults: readonly string[]) => void;

/**
 * Records an agent's request for a missing connection and returns the
 * result at once, reporting no outcome. Only the owner runtime has one.
 */
export type ConnectionAsk = (input: ConnectionRequestInput) => object;

interface Admission {
  access: AgentAccess;
  /** The session token or member pass the request presented; it is also a reflection pattern. */
  token: string;
  /** On a team host, the member the pass admitted. */
  member?: TeamMember;
}

/**
 * One admitted request while it runs. The access object is the shared one,
 * never a copy: the unlock drain compares access objects by identity.
 * `stop` ends only the member's operation, when the member is removed,
 * so its call answers `ACCESS_DENIED` rather than a broken connection.
 */
interface Running {
  access: AgentAccess;
  member?: TeamMember;
  stop: AbortController;
}

function values(request: IncomingMessage, name: string): string[] {
  const result: string[] = [];
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (request.rawHeaders[i].toLowerCase() === name) result.push(request.rawHeaders[i + 1]);
  }
  return result;
}

/**
 * The Host, Origin and credential-header checks every agent request passes
 * first; returns the presented credential ("" for a malformed Bearer header)
 * and removes both client authentication headers, which carry local session
 * credentials, never provider credentials.
 */
function presented(request: IncomingMessage, host: (value: string) => boolean): string {
  const hosts = values(request, "host");
  const bearer = values(request, "authorization");
  const apiKey = values(request, "x-api-key");
  if (hosts.length !== 1 || !host(hosts[0]) || values(request, "origin").length !== 0 ||
      bearer.length + apiKey.length !== 1) {
    throw new BlindDropError("ACCESS_DENIED");
  }
  const supplied = bearer.length ? /^Bearer ([A-Za-z0-9_-]+)$/i.exec(bearer[0])?.[1] : apiKey[0];
  delete request.headers.authorization;
  delete request.headers["x-api-key"];
  return supplied ?? "";
}

function authorize(request: IncomingMessage, authority: string, token: Buffer): string {
  const supplied = presented(request, value => value === authority);
  const bytes = Buffer.from(supplied, "utf8");
  if (bytes.length !== token.length || !timingSafeEqual(bytes, token)) {
    throw new BlindDropError("ACCESS_DENIED");
  }
  return supplied;
}

/** 127.0.0.1 on any port: each member process forwards from its own free local port. */
const LOOPBACK_AUTHORITY = /^127\.0\.0\.1:[0-9]{1,5}$/;

/**
 * A team host admits a member instead of comparing one token. The Host may be
 * 127.0.0.1 on any port or the one public name; a DNS-rebinding name and every
 * browser Origin are still refused. A request with no credential (the member
 * client's probe) is refused without a log record; a presented pass that
 * admits no member is refused and logged.
 */
function admitMember(request: IncomingMessage, team: TeamListener): { pass: string; member: TeamMember } {
  const pass = presented(request, value =>
    LOOPBACK_AUTHORITY.test(value) || (team.publicHost !== undefined && value.toLowerCase() === team.publicHost));
  if (!team.accessOn()) throw new BlindDropError("ACCESS_DENIED");
  const admission = pass === "" ? { refused: null } : team.admit(pass);
  if (!("member" in admission)) {
    team.refused(admission.refused);
    throw admission.reason === "license_lapsed"
      ? new BlindDropError("ACCESS_DENIED", LICENSE_LAPSED_MESSAGE)
      : new BlindDropError("ACCESS_DENIED");
  }
  return { pass, member: admission.member };
}

/**
 * Validates `--public-host`: one authority (a host name, optionally with a
 * port) as a proxy or tunnel sends it in Host. Returns it in lower case.
 */
export function publicHostAuthority(value: string): string {
  let url: URL;
  try {
    url = new URL(`https://${value}`);
  } catch {
    throw new BlindDropError("INVALID_INPUT");
  }
  const authority = value.toLowerCase();
  if (url.host !== authority || url.username !== "" || url.password !== "" || url.pathname !== "/" ||
      url.search !== "" || url.hash !== "" || LOOPBACK_AUTHORITY.test(authority)) {
    throw new BlindDropError("INVALID_INPUT");
  }
  return authority;
}

function readBody(request: IncomingMessage, limit: number, signal: AbortSignal): Promise<Buffer> {
  // Throwing from a Readable async iterator destroys the request/socket. Keep
  // the response alive long enough to return a static 413/504 instead.
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (error?: unknown) => {
      request.pause();
      request.off("data", onData);
      request.off("end", onEnd);
      request.off("error", onError);
      request.off("aborted", onError);
      signal.removeEventListener("abort", onAbort);
      if (error !== undefined) reject(error);
      else resolve(Buffer.concat(chunks, size));
    };
    const onData = (value: Buffer) => {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      size += chunk.length;
      if (size > limit) finish(new BlindDropError("REQUEST_TOO_LARGE"));
      else chunks.push(chunk);
    };
    const onEnd = () => finish();
    const onError = () => finish(new BlindDropError("UPSTREAM_ERROR"));
    const onAbort = () => finish(signal.reason);
    if (signal.aborted) { onAbort(); return; }
    request.on("data", onData);
    request.once("end", onEnd);
    request.once("error", onError);
    request.once("aborted", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function sendError(response: ServerResponse, error: unknown): void {
  if (response.destroyed) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const safe = publicError(error);
  response.writeHead(errorStatus(safe.code), {
    "content-type": "application/json",
    "cache-control": "no-store",
    "connection": "close"
  });
  response.end(JSON.stringify({ error: safe }));
}

function writeChunk(response: ServerResponse, chunk: Buffer, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => finish(new BlindDropError("SESSION_CLOSED"));
    const finish = (error?: Error | null) => {
      signal.removeEventListener("abort", onAbort);
      error ? reject(error) : resolve();
    };
    if (signal.aborted || response.destroyed) {
      finish(new BlindDropError("SESSION_CLOSED"));
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    response.write(chunk, finish);
  });
}

function systemErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function nextPort(port: number, initial: number): number | undefined {
  if (initial < DYNAMIC_PORT_MIN) {
    return port < MAX_PORT ? port + 1 : undefined;
  }
  const next = port === MAX_PORT ? DYNAMIC_PORT_MIN : port + 1;
  return next === initial ? undefined : next;
}

function checkedPort(port: number): number {
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new BlindDropError("INVALID_INPUT");
  }
  return port;
}

/** Each connection's SDK base URL on a listener origin. */
export function connectionUrls(origin: string, names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map(name => [name, `${origin}/api/${encodeURIComponent(name)}/`]));
}

/** Whether a team member's allow list (absent: every connection) names this connection. */
function allows(member: TeamMember | undefined, connection: string): boolean {
  return member?.allow === undefined || member.allow.includes(connection);
}

/**
 * Tool calls under one request's access: locked connections ask, the broker
 * serves the rest. A team member sees and calls only the connections its
 * allow list names, its calls are recorded under it, and `ended` (its
 * removal) stops its operation.
 */
function accessTools(
  access: AgentAccess,
  token: string,
  ask: UnlockAsk,
  member?: TeamMember,
  ended?: AbortSignal
): ToolHandler {
  const caller = member === undefined
    ? {}
    : { member: { id: member.id, name: member.name }, ...(member.allow === undefined ? {} : { allow: member.allow }) };
  const served = access.broker === undefined ? undefined : brokerTools(access.broker, [token], caller);
  return async (name, input, signal) => {
    if (ended?.aborted) return errorResult(new BlindDropError("ACCESS_DENIED"));
    if (access.unavailable !== undefined) return errorResult(new BlindDropError(access.unavailable));
    if (name === "list_connections") {
      if (member?.allow?.length === 0) return toolResult({ connections: [] });
      if (access.primary) {
        ask(null, []);
        return errorResult(new BlindDropError("VAULT_LOCKED"));
      }
      try {
        const usable = access.broker?.listConnections() ?? [];
        return toolResult({
          connections: [...usable, ...access.lockedItems].filter(item => allows(member, item.name))
        });
      } catch (error) {
        return errorResult(error);
      }
    }
    const connection = (input as { connection: string }).connection;
    const vaults = access.locked.get(connection);
    if (vaults !== undefined) {
      // A connection outside the member's list never asks for an unlock.
      if (!allows(member, connection)) return errorResult(new BlindDropError("ACCESS_DENIED"));
      ask(connection, vaults);
      return errorResult(new BlindDropError("VAULT_LOCKED"));
    }
    if (served === undefined) return errorResult(new BlindDropError("ACCESS_DENIED"));
    return served(name, input, ended === undefined ? signal : AbortSignal.any([signal, ended]));
  };
}

/**
 * `request_connection` under one request's access: recorded whatever is
 * locked, so it never raises an unlock; refused only while nothing is served.
 */
function requestTool(access: AgentAccess, requestConnection: ConnectionAsk): ConnectionRequestHandler {
  return async input => access.unavailable !== undefined
    ? errorResult(new BlindDropError(access.unavailable))
    : toolResult(requestConnection(input));
}

/**
 * The one agent request handler both listeners use. `admit` checks the caller
 * before anything else and returns the access the request keeps; `active`
 * holds every admitted request until it ends.
 */
function agentHandler(
  admit: (request: IncomingMessage) => Admission,
  active: Map<AbortController, Running>,
  ask: UnlockAsk,
  ended: (access: AgentAccess) => void,
  requestConnection?: ConnectionAsk
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return async (request, response) => {
    const { access, token, member } = admit(request);
    const target = request.url ?? "";
    if (!target.startsWith("/") || target.startsWith("//") || target.includes("#")) {
      throw new BlindDropError("INVALID_INPUT");
    }
    const isMcp = target === "/mcp";
    const match = /^\/api\/([^/?#]+)([/?][^#]*)?$/.exec(target);
    let connection: string | undefined;
    let broker: Broker | undefined;
    let path = "/";
    if (!isMcp) {
      try { connection = match ? decodeURIComponent(match[1]) : undefined; }
      catch { throw new BlindDropError("INVALID_INPUT"); }
      if (connection === undefined) throw new BlindDropError("ACCESS_DENIED");
      if (access.unavailable !== undefined) throw new BlindDropError(access.unavailable);
      const vaults = access.locked.get(connection);
      if (vaults !== undefined) {
        // A connection outside a member's list never asks for an unlock.
        if (!allows(member, connection)) throw new BlindDropError("ACCESS_DENIED");
        // Nothing is dispatched: the request only asks for the unlock.
        ask(connection, vaults);
        throw new BlindDropError("VAULT_LOCKED");
      }
      broker = access.names.includes(connection) ? access.broker : undefined;
      if (broker === undefined) throw new BlindDropError("ACCESS_DENIED");
      path = match?.[2] ?? "/";
      if (path.startsWith("?")) path = `/${path}`;
    }
    if (member === undefined) {
      if (active.size >= STREAM_LIMITS.concurrency) throw new BlindDropError("BUSY");
    } else if (active.size >= TEAM_HOST_CONCURRENCY ||
        [...active.values()].filter(running => running.member?.id === member.id).length >= TEAM_MEMBER_CONCURRENCY) {
      throw new BlindDropError("BUSY");
    }
    const controller = new AbortController();
    const stop = new AbortController();
    active.set(controller, { access, member, stop });
    const duration = isMcp ? DEFAULT_LIMITS.timeoutMs : STREAM_LIMITS.timeoutMs;
    const timer = setTimeout(() => controller.abort(new BlindDropError("TIMEOUT")),
      Math.max(0, Math.min(Date.now() + duration, access.expiresAt) - Date.now()));
    const abortDelivery = () => {
      if (response.headersSent) { response.destroy(); request.destroy(); }
      else { request.pause(); sendError(response, controller.signal.reason); }
    };
    const onClose = () => controller.abort(new BlindDropError("SESSION_CLOSED"));
    controller.signal.addEventListener("abort", abortDelivery, { once: true });
    response.once("close", onClose);
    response.on("error", () => undefined);
    request.on("error", () => undefined);
    const requestSignal = member === undefined
      ? controller.signal
      : AbortSignal.any([controller.signal, stop.signal]);
    try {
      const body = await readBody(
        request,
        isMcp ? MAX_MCP_MESSAGE_BYTES : STREAM_LIMITS.requestBytes,
        requestSignal
      );
      if (controller.signal.aborted) throw controller.signal.reason;
      if (stop.signal.aborted) throw stop.signal.reason;
      if (isMcp) {
        let parsed: unknown;
        if (request.method === "POST") {
          if (!isUtf8(body)) throw new BlindDropError("INVALID_INPUT");
          try { parsed = JSON.parse(body.toString("utf8")); }
          catch { throw new BlindDropError("INVALID_INPUT"); }
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new BlindDropError("INVALID_INPUT");
          }
        }
        // A fresh stateless MCP server for this request, bound to its access.
        const tools = member === undefined
          ? accessTools(access, token, ask)
          : accessTools(access, token, ask, member, stop.signal);
        const mcp = createMcpHandler(() => createToolServer(tools, undefined,
          requestConnection === undefined ? undefined : requestTool(access, requestConnection)));
        try {
          await toNodeHandler(mcp)(request, response, parsed);
        } finally {
          await mcp.close().catch(() => undefined);
        }
      } else {
        await broker!.executeStreaming({
          connection: connection!, method: request.method, path, headers: forwardedHeaders(request),
          ...(body.length ? { bodyBase64: body.toString("base64") } : {})
        }, {
          head(status, safeHeaders) {
            if (controller.signal.aborted) throw controller.signal.reason;
            if (stop.signal.aborted) throw stop.signal.reason;
            response.writeHead(status, { ...safeHeaders, "cache-control": "no-store" });
          },
          write: chunk => writeChunk(response, chunk, requestSignal)
        }, member === undefined
          ? { signal: requestSignal, extraPatterns: [token] }
          : {
              signal: requestSignal,
              extraPatterns: [token],
              member: { id: member.id, name: member.name },
              ...(member.allow === undefined ? {} : { allow: member.allow })
            });
        response.end();
      }
    } finally {
      clearTimeout(timer);
      active.delete(controller);
      controller.signal.removeEventListener("abort", abortDelivery);
      response.off("close", onClose);
      ended(access);
    }
  };
}

function forwardedHeaders(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = Object.create(null);
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return headers;
}

function agentServer(handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>): Server {
  const server = createServer({
    maxHeaderSize: STREAM_LIMITS.headerBytes,
    requestTimeout: STREAM_LIMITS.timeoutMs,
    headersTimeout: DEFAULT_LIMITS.timeoutMs
  }, (request, response) => {
    void handle(request, response).catch(error => sendError(response, error));
  });
  // The ordinary Node parser rejects malformed framing. Never echo its diagnostics.
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("connect", (_request, socket) => socket.destroy());
  server.on("upgrade", (_request, socket) => socket.destroy());
  return server;
}

/**
 * Binds 127.0.0.1 with the saved-port collision fallback, or on exactly
 * `port` when `fixed` (a team host: members and the proxy name that port);
 * returns the bound port.
 */
async function listen(server: Server, port: number, fixed = false): Promise<number> {
  let candidate = port;
  while (true) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(candidate, "127.0.0.1");
      });
      break;
    } catch (error) {
      const next = fixed || candidate === 0 || systemErrorCode(error) !== "EADDRINUSE"
        ? undefined
        : nextPort(candidate, port);
      if (next === undefined) throw new BlindDropError("PORT_UNAVAILABLE");
      candidate = next;
    }
  }
  const address = server.address();
  if (!address || typeof address === "string") throw new BlindDropError("INTERNAL_ERROR");
  return address.port;
}

function closeServer(server: Server): Promise<void> {
  const socketClosed = new Promise<void>(resolve => server.close(() => resolve()));
  server.closeAllConnections();
  return socketClosed;
}

/** One owner-unlocked, finite loopback session. No process-global lifecycle. */
export async function startHttpSession(
  broker: Broker,
  expiresAt: number,
  options: { port?: number } = {}
): Promise<HttpSession> {
  const port = checkedPort(options.port ?? 0);
  const names = broker.listConnections().map(connection => connection.name);
  const token = randomBytes(32).toString("base64url");
  const tokenBytes = Buffer.from(token, "utf8");
  const access: AgentAccess = {
    broker, names, locked: new Map(), lockedItems: [], primary: false, expiresAt
  };
  const active = new Map<AbortController, Running>();
  let authority = "";
  let stopped = false;
  let closePromise: Promise<void> | undefined;
  let finish!: () => void;
  const closed = new Promise<void>(resolve => { finish = resolve; });
  let expiryTimer: NodeJS.Timeout | undefined;

  const server = agentServer(agentHandler(request => {
    if (stopped || Date.now() >= expiresAt) throw new BlindDropError("SESSION_EXPIRED");
    authorize(request, authority, tokenBytes);
    return { access, token };
  }, active, () => undefined, () => undefined));

  async function close(): Promise<void> {
    if (closePromise) return closePromise;
    stopped = true;
    clearTimeout(expiryTimer);
    broker.close();
    tokenBytes.fill(0);
    for (const controller of active.keys()) controller.abort(new BlindDropError("SESSION_CLOSED"));
    closePromise = (async () => {
      await closeServer(server);
      finish();
    })();
    return closePromise;
  }

  let bound: number;
  try {
    bound = await listen(server, port);
  } catch (error) {
    await close();
    throw error;
  }
  server.on("error", () => { void close(); });
  authority = `127.0.0.1:${bound}`;
  const origin = `http://${authority}`;
  expiryTimer = setTimeout(() => { void close(); }, Math.max(0, expiresAt - Date.now()));
  return { token, mcpUrl: `${origin}/mcp`, connections: connectionUrls(origin, names), expiresAt, closed, close };
}

/** The owner runtime's agent listener: one for the runtime's lifetime. */
export interface AgentEndpoint {
  readonly port: number;
  readonly mcpUrl: string;
  readonly closed: Promise<void>;
  /** The connections' SDK base URLs on this listener. */
  urls(names: readonly string[]): Record<string, string>;
  /**
   * Replaces what the listener authorizes without closing it. With `drain`
   * (an unlock), requests running on the previous broker finish and it closes
   * after them; otherwise every broker closes at once, draining ones included.
   * Any token other than `token`, and `token` from `access.expiresAt` on, is
   * refused from now on. A team host admits members instead and ignores
   * `token`.
   */
  update(token: string, access: AgentAccess, drain: boolean): void;
  /**
   * Stops every running request of this team member, on every broker: each
   * answers 403 `ACCESS_DENIED` (a stream already started is cut). Refusing
   * its next request is the admission function's part.
   */
  endMember(id: string): void;
  close(): Promise<void>;
}

/**
 * `requestConnection` is the owner runtime's `request_connection`; without it
 * the tool is not offered. `team` makes this a team host's listener: members
 * are admitted by pass (no token), the Host check takes 127.0.0.1 on any port
 * and the public host, the port is fixed, and the request limits are per
 * member and per host.
 */
export async function startAgentEndpoint(
  port: number,
  token: string,
  access: AgentAccess,
  ask: UnlockAsk,
  requestConnection?: ConnectionAsk,
  team?: TeamListener
): Promise<AgentEndpoint> {
  let current = access;
  let currentToken = token;
  let tokenBytes = Buffer.from(token, "utf8");
  const draining = new Set<AgentAccess>();
  const active = new Map<AbortController, Running>();
  let authority = "";
  let stopped = false;
  let closePromise: Promise<void> | undefined;
  let finish!: () => void;
  const closed = new Promise<void>(resolve => { finish = resolve; });

  const holds = (held: AgentAccess): boolean => [...active.values()].some(running => running.access === held);

  /** A draining broker closes once no request that holds it is running. */
  function ended(held: AgentAccess): void {
    if (draining.has(held) && !holds(held)) {
      draining.delete(held);
      held.broker?.close();
    }
  }

  /** Closes these brokers now and aborts the requests that hold them. */
  function closeBrokers(accesses: Iterable<AgentAccess>): void {
    const closing = new Set([...accesses].filter(held => held.broker !== undefined));
    for (const held of closing) {
      draining.delete(held);
      held.broker!.close();
    }
    for (const [controller, running] of active) {
      if (closing.has(running.access)) controller.abort(new BlindDropError("SESSION_CLOSED"));
    }
  }

  const server = agentServer(agentHandler(request => {
    if (stopped) throw new BlindDropError("SESSION_CLOSED");
    // A stale or expired token is refused here, before it can reach a tool or
    // an SDK route, even if renewal is late.
    if (Date.now() >= current.expiresAt) throw new BlindDropError("ACCESS_DENIED");
    if (team !== undefined) {
      const { pass, member } = admitMember(request, team);
      return { access: current, token: pass, member };
    }
    return { access: current, token: authorize(request, authority, tokenBytes) };
  }, active, ask, ended, requestConnection));

  async function close(): Promise<void> {
    if (closePromise) return closePromise;
    stopped = true;
    closeBrokers([current, ...draining]);
    tokenBytes.fill(0);
    for (const controller of active.keys()) controller.abort(new BlindDropError("SESSION_CLOSED"));
    closePromise = (async () => {
      await closeServer(server);
      finish();
    })();
    return closePromise;
  }

  let bound: number;
  try {
    bound = await listen(server, checkedPort(port), team !== undefined);
  } catch (error) {
    await close();
    throw error;
  }
  server.on("error", () => { void close(); });
  authority = `127.0.0.1:${bound}`;
  const origin = `http://${authority}`;

  return {
    port: bound,
    mcpUrl: `${origin}/mcp`,
    closed,
    urls: names => connectionUrls(origin, names),
    update(nextToken, next, drain) {
      if (stopped) {
        next.broker?.close();
        return;
      }
      const previous = current;
      current = next;
      if (nextToken !== currentToken) {
        tokenBytes.fill(0);
        currentToken = nextToken;
        tokenBytes = Buffer.from(nextToken, "utf8");
      }
      if (previous === next) return;
      if (!drain) {
        closeBrokers([previous, ...draining]);
      } else if (previous.broker !== undefined) {
        draining.add(previous);
        ended(previous);
      }
    },
    endMember(id) {
      for (const running of active.values()) {
        if (running.member?.id === id) running.stop.abort(new BlindDropError("ACCESS_DENIED"));
      }
    },
    close
  };
}
