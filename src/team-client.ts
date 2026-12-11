// The member client: this machine's link to a team host. It is core, not paid:
// reaching your own BlindDrop on another of your machines is personal use.
//
// - `team join` writes `team.json` (route and pass, 0600) from an invite read
//   on stdin.
// - Each process (`agent --team`, `run --app --team`) holds one TeamLink. On
//   the HTTPS route it calls the host's address directly with the pass; on the
//   SSH route it starts its own `ssh -L` forward over a private local socket
//   (or a loopback port on Windows), as a child it stops when it exits. No
//   daemon.
// - Before each call an unauthenticated probe must come back with the
//   listener's own 403; otherwise the call is not sent and the caller gets
//   HOST_UNREACHABLE.
// - `run --app --team` never hands the pass to its program: a relay on
//   127.0.0.1:0 in this process takes a fresh token, for the one connection
//   and only while the command runs, and streams each request on with the pass.

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  accessSync,
  constants as fsConstants,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type RequestOptions,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, createServer as createTcpServer, isIP } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import { connectionTrust } from "./auth.js";
import { DEFAULT_LIMITS, STREAM_LIMITS } from "./broker.js";
import { BlindDropError, publicError } from "./errors.js";
import { errorStatus } from "./http.js";
import { TEAM_CLIENT_FILE, TEAM_KNOWN_HOSTS_FILE, writeOwnerFile } from "./owner-files.js";
import { decodeInvite, PASS_PATTERN, validateInvite, type SshRoute, type TeamInvite } from "./team-invite.js";
import { defaultVaultPath } from "./vault.js";

/** How long a probe may take before the host counts as unreachable. */
const PROBE_TIMEOUT_MS = 10_000;
/** How long a new SSH forward may take to accept on its local port. */
const FORWARD_START_MS = 15_000;
const FORWARD_POLL_MS = 100;
/** The probe reads at most this much of the listener's 403 body. */
const PROBE_BODY_BYTES = 4096;
/** ssh's host-key lookup name for the team host, so the check never depends on how the host is spelled. */
const HOST_KEY_ALIAS = "blinddrop-team-host";

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

/** `team.json`: the joined invite and, on the SSH route, an optional SSH key file for CI. */
export interface TeamFile extends TeamInvite {
  sshKey?: string;
}

function configDir(): string {
  return dirname(defaultVaultPath());
}

export function teamFilePath(): string {
  return join(configDir(), TEAM_CLIENT_FILE);
}

const SshKeySchema = z.string().min(1).max(4096).refine(value => isAbsolute(value) && !value.includes("\0"));

/** Reads `team.json`; undefined when this machine has not joined a team. A damaged file fails loudly. */
export function readTeamFile(): TeamFile | undefined {
  let text: string;
  try {
    text = readFileSync(teamFilePath(), "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return undefined;
    throw new BlindDropError("STORAGE_ERROR");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BlindDropError("STORAGE_ERROR");
  }
  if (typeof value !== "object" || value === null) throw new BlindDropError("STORAGE_ERROR");
  const { sshKey, ...invite } = value as Record<string, unknown>;
  try {
    const team: TeamFile = validateInvite(invite);
    if (sshKey !== undefined) {
      if (team.route.kind !== "ssh") throw new BlindDropError("INVALID_INPUT");
      team.sshKey = SshKeySchema.parse(sshKey);
    }
    return team;
  } catch {
    throw new BlindDropError("STORAGE_ERROR");
  }
}

/**
 * `team join`: decodes the invite and writes `team.json` (0600, atomic), the
 * only place the pass is kept. `sshKey` names an SSH private key file for the
 * SSH route (a CI job's restricted key); it is checked readable, never read.
 */
export function joinTeam(inviteText: string, options: { sshKey?: string } = {}): TeamFile {
  const invite = decodeInvite(inviteText);
  const team: TeamFile = { ...invite };
  if (options.sshKey !== undefined) {
    if (invite.route.kind !== "ssh") throw new BlindDropError("INVALID_INPUT");
    const path = resolve(options.sshKey);
    try {
      if (!statSync(path).isFile()) throw new BlindDropError("INVALID_INPUT");
      accessSync(path, fsConstants.R_OK);
    } catch {
      throw new BlindDropError("INVALID_INPUT");
    }
    team.sshKey = path;
  }
  writeOwnerFile(teamFilePath(), `${JSON.stringify({ v: 1, ...team })}\n`);
  return team;
}

/**
 * The desktop app's Settings → Team Leave: deletes `team.json` and the SSH
 * route's host-key file. A running `agent --team` reads `team.json` for each
 * call, so its next call answers that this machine has not joined a team.
 */
export function leaveTeam(): void {
  try {
    rmSync(teamFilePath(), { force: true });
    rmSync(join(configDir(), TEAM_KNOWN_HOSTS_FILE), { force: true });
  } catch {
    throw new BlindDropError("STORAGE_ERROR");
  }
}

/** Where calls go once the host is reachable: an origin, its trust, optional local socket, and the pass. */
interface TeamEndpoint {
  url: URL;
  /** POSIX SSH forward: local Unix domain socket path; absent for TCP/HTTPS. */
  socketPath?: string;
  /** Node's bundled roots plus the invite's CA, for the HTTPS route only; absent: Node's default trust. */
  ca?: string[];
  pass: string;
}

function requestOptions(endpoint: TeamEndpoint, path: string, method: string, headers: OutgoingHttpHeaders): RequestOptions {
  const { url } = endpoint;
  if (endpoint.socketPath !== undefined) {
    const finalHeaders: OutgoingHttpHeaders = Object.create(null);
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() !== "host") finalHeaders[name] = value;
    }
    finalHeaders.host = url.host;
    return {
      socketPath: endpoint.socketPath,
      path,
      method,
      headers: finalHeaders,
      agent: false,
    };
  }
  const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  return {
    protocol: url.protocol,
    hostname,
    port: url.port || (url.protocol === "https:" ? 443 : 80),
    path,
    method,
    headers,
    agent: false,
    ...(url.protocol === "https:"
      ? {
          // Certificate checks stay on; the invite's CA only adds trust, for this host only.
          rejectUnauthorized: true,
          ...(isIP(hostname) === 0 ? { servername: hostname } : {}),
          ...(endpoint.ca === undefined ? {} : { ca: endpoint.ca }),
        }
      : {}),
  };
}

function send(endpoint: TeamEndpoint, path: string, method: string, headers: OutgoingHttpHeaders) {
  const options = requestOptions(endpoint, path, method, headers);
  return endpoint.socketPath === undefined && endpoint.url.protocol === "https:"
    ? httpsRequest(options)
    : httpRequest(options);
}

/**
 * The unauthenticated probe: `GET /mcp` with no credential must come back as
 * the agent listener's own 403 `ACCESS_DENIED` (src/http.ts). Anything else (a
 * refused or reset connection, a dead forward, a proxy error page, a timeout,
 * a certificate the trust does not accept) means the host cannot be reached.
 * The listener logs no refusal for it.
 */
function probe(endpoint: TeamEndpoint, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolveProbe => {
    let done = false;
    const finish = (value: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      request.destroy();
      resolveProbe(value);
    };
    const onAbort = (): void => finish(false);
    const request = send(endpoint, "/mcp", "GET", { accept: "application/json" });
    const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
    signal.addEventListener("abort", onAbort, { once: true });
    request.on("error", () => finish(false));
    request.on("response", response => {
      if (response.statusCode !== 403) {
        response.resume();
        finish(false);
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > PROBE_BODY_BYTES) finish(false);
        else chunks.push(chunk);
      });
      response.on("error", () => finish(false));
      response.on("end", () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { error?: { code?: unknown } };
          finish(body.error?.code === "ACCESS_DENIED");
        } catch {
          finish(false);
        }
      });
    });
    request.end();
  });
}

type ForwardTarget =
  | { kind: "unix"; dir: string; socketPath: string }
  | { kind: "tcp"; port: number };

/** Keeps the final Unix socket path well under macOS's 104-byte sun_path limit. */
const MAX_UNIX_SOCKET_BYTES = 85;

function makeSocketDir(): string {
  const preferred = tmpdir();
  const sample = join(preferred, "bd-ssh-XXXXXX", "f.sock");
  const base = isAbsolute(preferred) && !preferred.includes(":") && !preferred.includes("%") &&
      Buffer.byteLength(sample, "utf8") <= MAX_UNIX_SOCKET_BYTES
    ? preferred
    : "/tmp";
  return mkdtempSync(join(base, "bd-ssh-"));
}

/** A free loopback port for a Windows forward; `ExitOnForwardFailure` catches the rare race. */
async function freeLoopbackPort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  await new Promise<void>(resolveClose => server.close(() => resolveClose()));
  if (address === null || typeof address === "string") throw new BlindDropError("INTERNAL_ERROR");
  return address.port;
}

function accepts(target: ForwardTarget): Promise<boolean> {
  return new Promise(resolveAccepts => {
    const socket = target.kind === "unix"
      ? connect(target.socketPath)
      : connect(target.port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolveAccepts(true); });
    socket.once("error", () => { socket.destroy(); resolveAccepts(false); });
  });
}

function sshQuotedPath(value: string): string {
  if (/[\x00-\x1f\x7f"]/.test(value)) throw new BlindDropError("INVALID_INPUT");
  return `"${value.replaceAll("%", "%%")}"`;
}

/** The ssh arguments for one forward, checking the host key from the invite only. */
export function sshArguments(route: SshRoute, local: number | string, knownHosts: string, sshKey?: string): string[] {
  return [
    "-N",
    "-o", "BatchMode=yes",
    "-o", "ExitOnForwardFailure=yes",
    "-o", "ServerAliveInterval=15",
    "-o", "StrictHostKeyChecking=yes",
    "-o", "ControlMaster=no",
    "-o", "ControlPath=none",
    "-o", "PermitLocalCommand=no",
    "-o", `UserKnownHostsFile=${sshQuotedPath(knownHosts)}`,
    "-o", "GlobalKnownHostsFile=/dev/null",
    "-o", `HostKeyAlias=${HOST_KEY_ALIAS}`,
    "-o", "CheckHostIP=no",
    ...(sshKey === undefined ? [] : ["-i", sshKey, "-o", "IdentitiesOnly=yes"]),
    "-p", String(route.port),
    "-L", typeof local === "string"
      ? `${local}:127.0.0.1:${route.agentPort}`
      : `127.0.0.1:${local}:127.0.0.1:${route.agentPort}`,
    "-l", route.user,
    "--",
    route.host,
  ];
}

/** One process's SSH forward to the team host: started on demand, restarted when its link died. */
class SshForward {
  private child: ChildProcess | undefined;
  private target: ForwardTarget | undefined;
  private ready = false;
  private starting: Promise<ForwardTarget> | undefined;
  private key = "";

  /** The local socket or port of a live forward for this route, starting one if needed. */
  ensure(team: TeamFile, signal: AbortSignal): Promise<ForwardTarget> {
    const route = team.route as SshRoute;
    const key = JSON.stringify([route, team.sshKey ?? null]);
    if (key !== this.key) this.stop();
    this.key = key;
    if (this.starting !== undefined) return this.starting;
    if (this.alive()) return Promise.resolve(this.target!);
    const attempt = this.start(route, team.sshKey, signal).finally(() => {
      if (this.starting === attempt) this.starting = undefined;
    });
    this.starting = attempt;
    return attempt;
  }

  private alive(): boolean {
    return this.ready && this.target !== undefined && this.child !== undefined &&
      this.child.exitCode === null && this.child.signalCode === null;
  }

  private running(child: ChildProcess): boolean {
    return this.child === child && child.exitCode === null && child.signalCode === null;
  }

  private cleanupTarget(target: ForwardTarget | undefined): void {
    if (target?.kind !== "unix") return;
    try {
      rmSync(target.dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of the private socket directory.
    }
  }

  private async start(route: SshRoute, sshKey: string | undefined, signal: AbortSignal): Promise<ForwardTarget> {
    const knownHosts = join(configDir(), TEAM_KNOWN_HOSTS_FILE);
    writeOwnerFile(knownHosts, `${HOST_KEY_ALIAS} ${route.hostKey}\n`);
    let target: ForwardTarget;
    if (process.platform === "win32") {
      target = { kind: "tcp", port: await freeLoopbackPort() };
    } else {
      const dir = makeSocketDir();
      target = { kind: "unix", dir, socketPath: join(dir, "f.sock") };
    }
    if (signal.aborted) {
      this.cleanupTarget(target);
      throw new BlindDropError("HOST_UNREACHABLE");
    }
    const local = target.kind === "unix" ? target.socketPath : target.port;
    let args: string[];
    let child: ChildProcess;
    try {
      args = sshArguments(route, local, knownHosts, sshKey);
      // stdin closed and stdout ignored: ssh -N reads and writes nothing there;
      // its own diagnostics (a refused key, a changed host key) go to stderr,
      // never to an agent's stdout.
      child = spawn("ssh", args, { stdio: ["ignore", "ignore", "inherit"] });
    } catch (error) {
      this.cleanupTarget(target);
      throw error;
    }
    child.once("error", () => undefined);
    child.once("exit", () => {
      if (this.child === child) {
        this.ready = false;
        this.cleanupTarget(target);
      }
    });
    this.child = child;
    this.target = target;
    this.ready = false;
    const deadline = Date.now() + FORWARD_START_MS;
    while (Date.now() < deadline && !signal.aborted) {
      if (!this.running(child)) {
        this.cleanupTarget(target);
        throw new BlindDropError("HOST_UNREACHABLE");
      }
      if (await accepts(target)) {
        if (!this.running(child)) {
          this.cleanupTarget(target);
          throw new BlindDropError("HOST_UNREACHABLE");
        }
        this.ready = true;
        return target;
      }
      await sleep(FORWARD_POLL_MS);
    }
    if (this.child === child) this.stop();
    else this.cleanupTarget(target);
    throw new BlindDropError("HOST_UNREACHABLE");
  }

  stop(): void {
    const child = this.child;
    const target = this.target;
    this.child = undefined;
    this.target = undefined;
    this.ready = false;
    this.starting = undefined;
    if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    this.cleanupTarget(target);
  }
}

/**
 * One process's link to the team host. `reach` returns where to send a call
 * once the probe has seen the listener's own 403; it throws HOST_UNREACHABLE
 * otherwise, and the call must not be sent.
 */
export class TeamLink {
  private readonly forward = new SshForward();
  private readonly onExit = (): void => this.close();

  constructor() {
    process.once("exit", this.onExit);
  }

  async reach(team: TeamFile, signal: AbortSignal): Promise<TeamEndpoint> {
    if (team.route.kind === "https") {
      const endpoint: TeamEndpoint = {
        url: new URL(team.route.url),
        pass: team.pass,
        ...(team.route.ca === undefined ? {} : { ca: connectionTrust(team.route.ca) }),
      };
      if (await probe(endpoint, signal)) return endpoint;
      throw new BlindDropError("HOST_UNREACHABLE");
    }
    // A dead link has ended the ssh child; ensure starts a new one before probing.
    const route = team.route;
    const target = await this.forward.ensure(team, signal);
    const endpoint: TeamEndpoint = target.kind === "unix"
      ? { url: new URL(`http://127.0.0.1:${route.agentPort}`), socketPath: target.socketPath, pass: team.pass }
      : { url: new URL(`http://127.0.0.1:${target.port}`), pass: team.pass };
    if (await probe(endpoint, signal)) return endpoint;
    throw new BlindDropError("HOST_UNREACHABLE");
  }

  close(): void {
    process.off("exit", this.onExit);
    this.forward.stop();
  }
}

/** A fetch for the official MCP client that calls the team host with its trust (the invite's CA on the HTTPS route). */
export function teamFetch(endpoint: TeamEndpoint): (input: string | URL, init?: RequestInit) => Promise<Response> {
  return (input, init = {}) => new Promise((resolveFetch, reject) => {
    const url = new URL(String(input));
    if (url.origin !== endpoint.url.origin) {
      reject(new TypeError("fetch failed", { cause: new BlindDropError("DESTINATION_DENIED") }));
      return;
    }
    const headers: OutgoingHttpHeaders = Object.create(null);
    new Headers(init.headers).forEach((value, name) => { headers[name] = value; });
    const body = init.body;
    if (body !== undefined && body !== null && typeof body !== "string" && !(body instanceof Uint8Array)) {
      reject(new TypeError("fetch failed", { cause: new BlindDropError("INVALID_INPUT") }));
      return;
    }
    if (typeof body === "string" || body instanceof Uint8Array) headers["content-length"] = String(Buffer.byteLength(body));
    const request = send(endpoint, `${url.pathname}${url.search}`, (init.method ?? "GET").toUpperCase(), headers);
    const signal = init.signal ?? undefined;
    const onAbort = (): void => { request.destroy(signal?.reason instanceof Error ? signal.reason : new Error("aborted")); };
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    request.on("error", error => {
      signal?.removeEventListener("abort", onAbort);
      reject(new TypeError("fetch failed", { cause: error }));
    });
    request.on("response", response => {
      const status = response.statusCode ?? 502;
      const nullBody = status === 204 || status === 205 || status === 304 || init.method === "HEAD";
      const responseHeaders = new Headers();
      for (let i = 0; i < response.rawHeaders.length; i += 2) {
        responseHeaders.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
      }
      response.once("close", () => signal?.removeEventListener("abort", onAbort));
      if (nullBody) response.resume();
      resolveFetch(new Response(nullBody ? null : Readable.toWeb(response) as ReadableStream<Uint8Array>, {
        status, statusText: response.statusMessage ?? "", headers: responseHeaders,
      }));
    });
    request.end(body ?? undefined);
  });
}

/** What `run` gives its child and what ends it (src/cli.ts RunSession). */
export interface Relay {
  token: string;
  connections: Record<string, string>;
  closed: Promise<void>;
  close(): Promise<void>;
}

function values(request: IncomingMessage, name: string): string[] {
  const result: string[] = [];
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (request.rawHeaders[i].toLowerCase() === name) result.push(request.rawHeaders[i + 1]);
  }
  return result;
}

function relayError(response: ServerResponse, error: unknown): void {
  if (response.destroyed) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const safe = publicError(error);
  response.writeHead(errorStatus(safe.code), { "content-type": "application/json", "cache-control": "no-store", connection: "close" });
  response.end(JSON.stringify({ error: safe }));
}

function forwardedHeaders(headers: IncomingHttpHeaders, pass: string): OutgoingHttpHeaders {
  const nominated = new Set(String(headers.connection ?? "").split(",").map(token => token.trim().toLowerCase()));
  const result: OutgoingHttpHeaders = Object.create(null);
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name) || nominated.has(name) || name === "host" ||
        name === "authorization" || name === "x-api-key") continue;
    result[name] = value;
  }
  result.authorization = `Bearer ${pass}`;
  return result;
}

/**
 * Validates and canonicalizes a relay request URL to `/api/<connection><suffix><query>`.
 * Rejects backslashes, fragments, ASCII controls, `//`, bad percent-encoding, and any
 * `.` / `..` / `/` / `\` path segment before or after percent-decoding, so a child
 * cannot traverse out of its one authorized connection.
 */
function canonicalRelayTarget(rawUrl: string, connection: string): string | undefined {
  if (rawUrl === "" || rawUrl.includes("\\") || rawUrl.includes("#") || /[\x00-\x1f\x7f]/.test(rawUrl)) {
    return undefined;
  }
  const queryStart = rawUrl.indexOf("?");
  const pathname = queryStart === -1 ? rawUrl : rawUrl.slice(0, queryStart);
  const query = queryStart === -1 ? "" : rawUrl.slice(queryStart);
  if (pathname.includes("//")) return undefined;
  const match = /^\/api\/([^/]+)(\/.*)?$/.exec(pathname);
  if (match === null) return undefined;
  let decodedConnection: string;
  try {
    decodedConnection = decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
  if (decodedConnection !== connection) return undefined;
  const suffix = match[2] ?? "";
  if (suffix !== "") {
    for (const segment of suffix.slice(1).split("/")) {
      if (segment === "." || segment === "..") return undefined;
      let decoded: string;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        return undefined;
      }
      if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
        return undefined;
      }
    }
  }
  return `/api/${encodeURIComponent(connection)}${suffix}${query}`;
}

/**
 * `run --app --team`'s relay on 127.0.0.1:0. It accepts only its own fresh
 * token, only the named connection's base URL, and only until `close` (the
 * command's exit). Each request is probed, then streamed to the host with the
 * pass; the reply streams back. The program never receives the pass.
 */
export async function startRelay(link: TeamLink, team: TeamFile, connection: string): Promise<Relay> {
  if (!PASS_PATTERN.test(team.pass)) throw new BlindDropError("STORAGE_ERROR");
  const token = randomBytes(32).toString("base64url");
  const tokenBytes = Buffer.from(token, "utf8");
  const stopping = new AbortController();
  let authority = "";
  let finish!: () => void;
  const closed = new Promise<void>(resolveClosed => { finish = resolveClosed; });

  const admittedTarget = (request: IncomingMessage): string | undefined => {
    const hosts = values(request, "host");
    const bearer = values(request, "authorization");
    const apiKey = values(request, "x-api-key");
    if (hosts.length !== 1 || hosts[0] !== authority || values(request, "origin").length !== 0 ||
        bearer.length + apiKey.length !== 1) return undefined;
    const supplied = Buffer.from((bearer.length ? /^Bearer ([A-Za-z0-9_-]+)$/i.exec(bearer[0])?.[1] : apiKey[0]) ?? "", "utf8");
    if (supplied.length !== tokenBytes.length || !timingSafeEqual(supplied, tokenBytes)) return undefined;
    return canonicalRelayTarget(request.url ?? "", connection);
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const target = stopping.signal.aborted ? undefined : admittedTarget(request);
    if (target === undefined) throw new BlindDropError("ACCESS_DENIED");
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, stopping.signal]);
    response.once("close", () => controller.abort());
    request.pause();
    const endpoint = await link.reach(team, signal);
    if (signal.aborted) throw new BlindDropError("SESSION_CLOSED");
    const upstream = send(endpoint, target, request.method ?? "GET", forwardedHeaders(request.headers, endpoint.pass));
    let replyStream: IncomingMessage | undefined;
    const abort = (): void => {
      const closedError = new BlindDropError("SESSION_CLOSED");
      replyStream?.destroy(closedError);
      upstream.destroy(closedError);
    };
    signal.addEventListener("abort", abort, { once: true });
    await new Promise<void>((resolveDone, reject) => {
      let settled = false;
      let gotResponse = false;
      const done = (error?: unknown): void => {
        if (settled) return;
        settled = true;
        if (error !== undefined) reject(error);
        else resolveDone();
      };
      upstream.on("error", error => done(error instanceof BlindDropError ? error : new BlindDropError("UPSTREAM_ERROR")));
      upstream.once("close", () => {
        if (!gotResponse) done(signal.aborted ? new BlindDropError("SESSION_CLOSED") : new BlindDropError("UPSTREAM_ERROR"));
      });
      request.on("error", () => upstream.destroy(new BlindDropError("SESSION_CLOSED")));
      upstream.on("response", reply => {
        gotResponse = true;
        replyStream = reply;
        if ((reply.statusMessage ?? "").includes(endpoint.pass)) {
          reply.destroy();
          done(new BlindDropError("RESPONSE_BLOCKED"));
          return;
        }
        const headers: OutgoingHttpHeaders = Object.create(null);
        for (const [name, value] of Object.entries(reply.headers)) {
          if (value === undefined || HOP_BY_HOP.has(name)) continue;
          const entries = Array.isArray(value) ? value : [value];
          if (entries.some(entry => entry.includes(endpoint.pass))) {
            reply.destroy();
            done(new BlindDropError("RESPONSE_BLOCKED"));
            return;
          }
          headers[name] = value;
        }
        response.writeHead(reply.statusCode ?? 502, headers);
        reply.on("error", () => done(new BlindDropError("UPSTREAM_ERROR")));
        reply.once("close", () => {
          if (!reply.complete) done(signal.aborted ? new BlindDropError("SESSION_CLOSED") : new BlindDropError("UPSTREAM_ERROR"));
        });
        reply.pipe(response);
        response.once("finish", () => done());
        response.once("close", () => done());
      });
      if (signal.aborted) {
        abort();
        return;
      }
      request.pipe(upstream);
    }).finally(() => signal.removeEventListener("abort", abort));
  }

  const server = createServer({
    maxHeaderSize: STREAM_LIMITS.headerBytes,
    requestTimeout: STREAM_LIMITS.timeoutMs,
    headersTimeout: DEFAULT_LIMITS.timeoutMs,
  }, (request, response) => {
    request.on("error", () => undefined);
    response.on("error", () => undefined);
    void handle(request, response).catch(error => relayError(response, error));
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("connect", (_request, socket) => socket.destroy());
  server.on("upgrade", (_request, socket) => socket.destroy());
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new BlindDropError("INTERNAL_ERROR");
  authority = `127.0.0.1:${address.port}`;
  let closing: Promise<void> | undefined;
  return {
    token,
    connections: { [connection]: `http://${authority}/api/${encodeURIComponent(connection)}/` },
    closed,
    close: () => {
      closing ??= (async () => {
        stopping.abort();
        tokenBytes.fill(0);
        const done = new Promise<void>(resolveClose => server.close(() => resolveClose()));
        server.closeAllConnections();
        await done;
        finish();
      })();
      return closing;
    },
  };
}
