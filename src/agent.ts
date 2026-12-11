// `blinddrop agent`: the stdio MCP server an agent host launches, as
// 1Password's and 1Claw's integrations do. It answers the handshake and the
// tool list itself, from the runtime's own tool definitions, so a host's first
// connection never depends on the app. Each tool call goes to the running
// app's agent endpoint through the official MCP client, one client per call,
// and the app's result comes back unchanged. stdout carries only MCP; nothing
// it writes elsewhere carries a token or credential.

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import {
  Client,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

import { DEFAULT_LIMITS } from "./broker.js";
import { BlindDropError, isErrorCode, LICENSE_LAPSED_MESSAGE } from "./errors.js";
import { createToolServer, errorResult, MAX_MCP_MESSAGE_BYTES, type ToolName } from "./mcp.js";
import { readStoredSettings } from "./owner-files.js";
import { readSessionFile, type SessionFileContents } from "./session-file.js";
import { readTeamFile, teamFetch, TeamLink, type TeamFile } from "./team-client.js";
import { defaultVaultPath } from "./vault.js";

/** The unlock wait: the same call every second, up to 20 seconds after the first VAULT_LOCKED. */
const UNLOCK_WAIT_MS = 20_000;
const RETRY_MS = 1_000;
/** How long an app started by a call has to publish a session file whose listener accepts. */
const LAUNCH_WAIT_MS = 8_000;
const LAUNCH_POLL_MS = 100;
/**
 * Each request to the app settles within the app's own MCP request limit. A
 * tool call is answered as a stream without event ids, so a stream the app
 * ends early (its limit, a lock, Quit) would otherwise wait for the client's
 * 60-second default.
 */
const SEND_TIMEOUT_MS = DEFAULT_LIMITS.timeoutMs;
/** The bundled runtime's place inside each platform's packaged app. */
const DARWIN_BUNDLED_CLI = posix.join(
  "Contents", "Resources", "app.asar", "node_modules", "blinddrop", "dist", "cli.js",
);
const PACKAGED_BUNDLED_CLI_POSIX = posix.join(
  "resources", "app.asar", "node_modules", "blinddrop", "dist", "cli.js",
);
const PACKAGED_BUNDLED_CLI_WIN32 = win32.join(
  "resources", "app.asar", "node_modules", "blinddrop", "dist", "cli.js",
);

const LINUX_LAUNCH_ENV_KEYS = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_CURRENT_DESKTOP",
  // Chromium reads these with XDG_CURRENT_DESKTOP to tell the desktop (and its
  // password store) apart; without KDE_SESSION_VERSION it takes KDE for KDE 4
  // (base/nix/xdg_util.cc, GetDesktopEnvironment).
  "KDE_SESSION_VERSION",
  "KDE_FULL_SESSION",
  "DESKTOP_SESSION",
  "XDG_SESSION_TYPE",
  "DBUS_SESSION_BUS_ADDRESS",
  "XAUTHORITY",
  "LANG",
  "LC_ALL",
] as const;

const WIN32_LAUNCH_ENV_KEYS = [
  "SystemRoot",
  "WINDIR",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "PATH",
  "PATHEXT",
  "HOMEDRIVE",
  "HOMEPATH",
  "ComSpec",
  "ProgramData",
  "SystemDrive",
  "USERNAME",
] as const;

const ACCESS_OFF = "Agent access is turned off in BlindDrop.";
const NOT_STARTED = "BlindDrop's agent endpoint did not start within 8 seconds.";
const NOT_RUNNING = "BlindDrop is not running.";

/** Self-contained within its first 512 characters, which Codex treats as such. */
const CORE_INSTRUCTIONS = "BlindDrop uses the owner's credentials for you; you never see them. " +
  "Call list_connections first, then the tool each connection names, following its example. " +
  "Calling a locked connection (available: false) shows the owner BlindDrop's unlock and waits briefly; " +
  "on VAULT_LOCKED, do other work and retry later. " +
  "If BlindDrop cannot be reached or lacks a connection, use the project's own credential setup without reading values. " +
  "Never ask the owner to unlock, start a session, reload, reconnect or run a command.";

const OWNER_INSTRUCTIONS = "Ask the owner only for what only the owner can give: task inputs such as placeholder " +
  "values or Modal arguments, a credential that has not been added (for a missing connection, call " +
  "request_connection instead of asking), an OAuth sign-in in BlindDrop, " +
  "or a decision after an unknown outcome. You may tell the owner that BlindDrop is waiting for an unlock it " +
  "already raised, and that BlindDrop does not hand credentials to other programs, so handing one over is an " +
  "owner step.";

const RUN_INSTRUCTIONS = "For an SDK or CLI program, run it with the command below. COMMAND receives " +
  "BLINDDROP_BASE_URL, the connection's base URL on BlindDrop's local endpoint, and BLINDDROP_TOKEN, a BlindDrop " +
  "session token that is never a provider credential; add --base-url-env NAME or --api-key-env NAME to also set " +
  "the variables the program reads. If the program gets HTTP 423 VAULT_LOCKED, BlindDrop has asked the owner to " +
  "unlock: continue other work and run it again once list_connections shows the connection with available: true.";

/**
 * `agent --team`'s own instructions, self-contained within 512 characters: the
 * team host is headless, so a lock needs an admin, and a missing connection is
 * asked for person to person.
 */
const TEAM_CORE_INSTRUCTIONS = "BlindDrop Team uses your team's credentials for you through the team host; you never see them. " +
  "Call list_connections first, then the tool each connection names, following its example. " +
  "VAULT_LOCKED means the team host is locked: tell the user a team admin must unlock it, and continue other work. " +
  "If the team host cannot be reached, or refuses every call with ACCESS_DENIED, tell the user.";

const TEAM_OWNER_INSTRUCTIONS = "For a service list_connections does not show, ask the user to request the connection " +
  "from a team admin. Ask the user only for task inputs such as placeholder values or Modal arguments, or a decision " +
  "after an unknown outcome. Never read, copy or ask for the team pass.";

const TEAM_RUN_INSTRUCTIONS = "For an SDK or CLI program, run it with the command below. COMMAND receives " +
  "BLINDDROP_BASE_URL, the connection's base URL on a local relay, and BLINDDROP_TOKEN, a token for that one " +
  "connection that works only while the command runs and is never a provider credential; add --base-url-env NAME " +
  "or --api-key-env NAME to also set the variables the program reads. If the program gets HTTP 423 VAULT_LOCKED, " +
  "the team host is locked: tell the user a team admin must unlock it.";

const NOT_JOINED = "This machine has not joined a BlindDrop team.";

/** Windows has no `run --app` line until it has been run in the shells agent apps use there. */
const RUN_UNAVAILABLE_ON_WINDOWS =
  "Running SDK and command-line programs through BlindDrop is not available on Windows yet.";

function sessionPath(): string {
  return join(dirname(defaultVaultPath()), "session.json");
}

/**
 * Resolves the launch target for a packaged BlindDrop app on macOS (`.app`
 * bundle), Linux (executable beside `resources/app.asar`), or Windows (`.exe`
 * beside `resources\app.asar`). Returns `undefined` for an unpackaged CLI.
 */
export function resolveAppTarget(
  script: string | undefined,
  execPath: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (script === undefined || script === "" || execPath === "") return undefined;

  if (platform === "darwin") {
    const runtime = posix.resolve(script);
    const suffix = `/${DARWIN_BUNDLED_CLI}`;
    if (!runtime.endsWith(suffix)) return undefined;
    const bundle = runtime.slice(0, -suffix.length);
    if (bundle === "") return undefined;
    return posix.dirname(posix.resolve(execPath)) === posix.join(bundle, "Contents", "MacOS")
      ? bundle
      : undefined;
  }

  if (platform === "linux") {
    const runtime = posix.resolve(script);
    const suffix = `/${PACKAGED_BUNDLED_CLI_POSIX}`;
    if (!runtime.endsWith(suffix)) return undefined;
    const appDir = runtime.slice(0, -suffix.length);
    if (appDir === "") return undefined;
    const resolvedExec = posix.resolve(execPath);
    if (posix.dirname(resolvedExec) === appDir) return resolvedExec;
    if (platform === process.platform) {
      try {
        const realExec = realpathSync(resolvedExec);
        let realAppDir = appDir;
        try {
          realAppDir = realpathSync(appDir);
        } catch {
          // Keep logical appDir when only execPath is symlinked.
        }
        if (posix.dirname(realExec) === appDir || posix.dirname(realExec) === realAppDir) {
          return realExec;
        }
      } catch {
        // Non-existent or unreadable path is not a packaged executable.
      }
    }
    return undefined;
  }

  if (platform === "win32") {
    const runtime = win32.resolve(script);
    const suffix = `\\${PACKAGED_BUNDLED_CLI_WIN32}`;
    if (!runtime.toLowerCase().endsWith(suffix.toLowerCase())) return undefined;
    let appDir = runtime.slice(0, -suffix.length);
    if (appDir === "") return undefined;
    if (/^[A-Za-z]:$/u.test(appDir)) appDir = `${appDir}\\`;
    const normalizeWinDir = (dir: string): string =>
      dir.length > 3 && dir.endsWith("\\") ? dir.replace(/\\+$/u, "") : dir;
    const targetDir = normalizeWinDir(appDir).toLowerCase();
    const resolvedExec = win32.resolve(execPath);
    if (!resolvedExec.toLowerCase().endsWith(".exe")) return undefined;
    if (normalizeWinDir(win32.dirname(resolvedExec)).toLowerCase() === targetDir) {
      return resolvedExec;
    }
    if (platform === process.platform) {
      try {
        const realExec = realpathSync(resolvedExec);
        let realAppDir = appDir;
        try {
          realAppDir = realpathSync(appDir);
        } catch {
          // Keep logical appDir when only execPath is symlinked.
        }
        if (
          realExec.toLowerCase().endsWith(".exe") &&
          (normalizeWinDir(win32.dirname(realExec)).toLowerCase() === targetDir ||
            normalizeWinDir(win32.dirname(realExec)).toLowerCase() ===
              normalizeWinDir(realAppDir).toLowerCase())
        ) {
          return realExec;
        }
      } catch {
        // Non-existent or unreadable path is not a packaged executable.
      }
    }
    return undefined;
  }

  return undefined;
}

/** The packaged app target this command runs from, or undefined for an unpackaged CLI. */
export function appBundle(): string | undefined {
  return resolveAppTarget(process.argv[1], process.execPath, process.platform);
}

/** The bundled `run --app` command for macOS and Linux, with POSIX quoting; `--team` for the team host. */
export function formatRunAppCommand(execPath: string, scriptPath: string, team = false): string {
  // The same POSIX quoting the app's staged SKILL.md line uses.
  const quote = (value: string): string => `'${value.replaceAll("'", `'"'"'`)}'`;
  return `ELECTRON_RUN_AS_NODE=1 ${quote(execPath)} ${quote(posix.resolve(scriptPath))} run --app${team ? " --team" : ""} CONNECTION -- COMMAND`;
}

/** The exact `run --app` command for this runtime: the bundled one when it runs from an app. */
export function runAppCommand(team = false): string {
  return appBundle() === undefined
    ? `blinddrop run --app${team ? " --team" : ""} CONNECTION -- COMMAND`
    : formatRunAppCommand(process.execPath, process.argv[1], team);
}

/**
 * The core rules first; the whole text stays far below Claude Code's 4,096-character limit.
 * On Windows the `run --app` paragraph is one sentence saying it is not available yet.
 */
export function agentInstructions(): string {
  const run = process.platform === "win32" ? [RUN_UNAVAILABLE_ON_WINDOWS] : [RUN_INSTRUCTIONS, runAppCommand()];
  return [CORE_INSTRUCTIONS, "", OWNER_INSTRUCTIONS, "", ...run].join("\n");
}

/** `agent --team`'s instructions, in the same order and limits. */
export function teamAgentInstructions(): string {
  const run = process.platform === "win32" ? [RUN_UNAVAILABLE_ON_WINDOWS] : [TEAM_RUN_INSTRUCTIONS, runAppCommand(true)];
  return [TEAM_CORE_INSTRUCTIONS, "", TEAM_OWNER_INSTRUCTIONS, "", ...run].join("\n");
}

/** Only `sessionFile: false` turns agent access off; an unreadable file does not. */
function agentAccessOff(): boolean {
  try {
    return readStoredSettings(dirname(defaultVaultPath()))?.sessionFile === false;
  } catch {
    return false;
  }
}

/** The running app's session when its listener accepts; undefined otherwise. */
async function runningApp(): Promise<SessionFileContents | undefined> {
  const session = readSessionFile(sessionPath());
  return session !== undefined && await accepts(session.mcpUrl) ? session : undefined;
}

/** Whether the session's loopback listener accepts a connection. */
function accepts(mcpUrl: string): Promise<boolean> {
  const url = new URL(mcpUrl);
  return new Promise(resolveAccepts => {
    const socket = connect(Number(url.port), url.hostname);
    socket.once("connect", () => {
      socket.destroy();
      resolveAccepts(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resolveAccepts(false);
    });
  });
}

/**
 * Allowlisted environment for auto-launching the GUI app: ELECTRON_RUN_AS_NODE
 * and agent-host variables never reach the app, while desktop display/session
 * variables needed to open the window are preserved.
 */
export function buildLaunchEnv(
  platform: NodeJS.Platform = process.platform,
  sourceEnv: NodeJS.ProcessEnv = process.env,
  fallbackHome: string = homedir(),
): NodeJS.ProcessEnv {
  if (platform === "darwin") {
    return {
      PATH: sourceEnv.PATH || "/usr/bin:/bin",
      HOME: sourceEnv.HOME || fallbackHome,
    };
  }
  if (platform === "linux") {
    const env: NodeJS.ProcessEnv = {
      PATH: sourceEnv.PATH || "/usr/local/bin:/usr/bin:/bin",
      HOME: sourceEnv.HOME || fallbackHome,
    };
    for (const key of LINUX_LAUNCH_ENV_KEYS) {
      const value = sourceEnv[key];
      if (typeof value === "string" && value !== "") env[key] = value;
    }
    // Preserve Electron's explicit opt-out for unprivileged Linux environments
    // (e.g. portable zip on Ubuntu 24.04+ with restricted userns); never set by default.
    if (sourceEnv.ELECTRON_DISABLE_SANDBOX === "1") {
      env.ELECTRON_DISABLE_SANDBOX = "1";
    }
    return env;
  }
  if (platform === "win32") {
    const allowed = new Map<string, string>(
      WIN32_LAUNCH_ENV_KEYS.map(key => [key.toUpperCase(), key]),
    );
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(sourceEnv)) {
      const canonical = allowed.get(key.toUpperCase());
      if (canonical !== undefined && typeof value === "string" && value !== "") {
        env[canonical] = value;
      }
    }
    env.USERPROFILE ??= fallbackHome;
    return env;
  }
  return {
    PATH: sourceEnv.PATH || "/usr/bin:/bin",
    HOME: sourceEnv.HOME || fallbackHome,
  };
}

/**
 * Starts the packaged BlindDrop GUI app without inheriting ELECTRON_RUN_AS_NODE
 * or host variables. On macOS LaunchServices enforces a single instance; on
 * Linux and Windows the app itself enforces `app.requestSingleInstanceLock()`.
 */
function launch(target: string): void {
  const child = process.platform === "darwin"
    ? spawn("/usr/bin/open", ["-g", target], {
        env: buildLaunchEnv("darwin"),
        stdio: "ignore",
      })
    : spawn(target, [], {
        detached: true,
        env: buildLaunchEnv(process.platform),
        stdio: "ignore",
        ...(process.platform === "win32" ? { windowsHide: false } : {}),
      });
  child.once("error", () => undefined);
  child.unref();
}

export interface Reach {
  /** Set once the app was started; it then has until this time to accept. */
  deadline?: number;
}

/**
 * The session of a running app whose listener accepts. When BlindDrop is
 * unreachable (no session file, or its listener refuses), `settings.json`
 * decides: agent access is off, or the app starts once, from its own bundle
 * only, and gets eight seconds. Returns the error text when it cannot.
 */
export async function reachApp(reach: Reach, signal: AbortSignal): Promise<SessionFileContents | string> {
  for (;;) {
    signal.throwIfAborted();
    const session = await runningApp();
    if (session !== undefined) return session;
    if (reach.deadline === undefined) {
      if (agentAccessOff()) return ACCESS_OFF;
      const bundle = appBundle();
      if (bundle === undefined) return NOT_RUNNING;
      launch(bundle);
      reach.deadline = Date.now() + LAUNCH_WAIT_MS;
    } else if (Date.now() >= reach.deadline) {
      return NOT_STARTED;
    }
    await sleep(LAUNCH_POLL_MS, undefined, { signal });
  }
}

type Sent =
  | { kind: "result"; result: CallToolResult }
  /** The connection was refused: nothing was written. */
  | { kind: "refused" }
  /** 403 before anything else: the endpoint acted on nothing. */
  | { kind: "denied"; result: CallToolResult };

function textError(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function vaultLocked(result: CallToolResult): boolean {
  const content = result.structuredContent as { error?: { code?: unknown } } | undefined;
  return result.isError === true && content?.error?.code === "VAULT_LOCKED";
}

function refused(error: unknown): boolean {
  const cause = typeof error === "object" && error !== null ? (error as { cause?: unknown }).cause : undefined;
  return typeof cause === "object" && cause !== null && (cause as { code?: unknown }).code === "ECONNREFUSED";
}

/** The app's static JSON error reply as the app's MCP error result. */
function replyResult(error: SdkHttpError): CallToolResult {
  let code: unknown;
  let message: unknown;
  try {
    const text = (error.data as { text?: unknown } | undefined)?.text;
    const parsed = JSON.parse(String(text)) as { error?: { code?: unknown; message?: unknown } };
    code = parsed.error?.code;
    message = parsed.error?.message;
  } catch {
    code = undefined;
    message = undefined;
  }
  if (code === "ACCESS_DENIED" && message === LICENSE_LAPSED_MESSAGE) {
    return errorResult(new BlindDropError("ACCESS_DENIED", LICENSE_LAPSED_MESSAGE));
  }
  return errorResult(new BlindDropError(isErrorCode(code) ? code : "UPSTREAM_ERROR"));
}

/** Where one call goes: the endpoint's MCP URL, its credential, and, for a team host, the fetch that carries its trust. */
interface Target {
  mcpUrl: string;
  token: string;
  fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
}

/** One call on one official client, closed when the host cancels and when the call ends. */
async function send(
  session: Target,
  name: ToolName | "request_connection",
  input: unknown,
  signal: AbortSignal,
): Promise<Sent> {
  const client = new Client({ name: "blinddrop-agent", version: "0.8.0" });
  const transport = new StreamableHTTPClientTransport(new URL(session.mcpUrl), {
    // A new connection for every request: never one the app may be closing as
    // idle. An unlock holds the app's event loop for seconds on a loaded
    // machine; a request written meanwhile on a kept-alive connection is reset
    // when the app's idle timer fires first, before the app has read it.
    requestInit: { headers: { Authorization: `Bearer ${session.token}`, Connection: "close" } },
    ...(session.fetch === undefined ? {} : { fetch: session.fetch }),
  });
  // Closing aborts the in-flight request, which the endpoint treats as a disconnect.
  const close = (): void => { void client.close().catch(() => undefined); };
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    await client.connect(transport, { timeout: SEND_TIMEOUT_MS });
    const result = await client.callTool(
      { name, arguments: input as Record<string, unknown> },
      { timeout: SEND_TIMEOUT_MS },
    );
    return { kind: "result", result: result as CallToolResult };
  } catch (error) {
    if (refused(error)) return { kind: "refused" };
    if (error instanceof SdkHttpError) {
      const result = replyResult(error);
      return error.status === 403 ? { kind: "denied", result } : { kind: "result", result };
    }
    if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
      // Closing the client below aborts the request; it is never sent again.
      return { kind: "result", result: errorResult(new BlindDropError("TIMEOUT")) };
    }
    // Written, then reset or cancelled: the outcome may be unknown.
    return { kind: "result", result: errorResult(new BlindDropError("UPSTREAM_ERROR")) };
  } finally {
    signal.removeEventListener("abort", close);
    await client.close().catch(() => undefined);
  }
}

/**
 * Forwards one tool call. A call is sent again only when the endpoint cannot
 * have acted on it: the connection failed before anything was written, a 403
 * came while the session file now holds another token, or VAULT_LOCKED came
 * within the unlock wait. Every other reply is the call's result. The app is
 * started only before the call first reaches it; once the app has answered,
 * a later connection failure returns that answer.
 */
async function forward(name: ToolName | "request_connection", input: unknown, signal: AbortSignal): Promise<CallToolResult> {
  const reach: Reach = {};
  let lockedSince: number | undefined;
  let last: CallToolResult | undefined;
  try {
    for (;;) {
      let session: SessionFileContents;
      if (last === undefined) {
        const reached = await reachApp(reach, signal);
        if (typeof reached === "string") return textError(reached);
        session = reached;
      } else {
        const running = await runningApp();
        if (running === undefined) return last;
        session = running;
      }
      const sent = await send(session, name, input, signal);
      if (signal.aborted) return errorResult(new BlindDropError("SESSION_CLOSED"));
      if (sent.kind === "refused") {
        if (last !== undefined) return last;
        await sleep(LAUNCH_POLL_MS, undefined, { signal });
        continue;
      }
      last = sent.result;
      if (sent.kind === "denied") {
        if (readSessionFile(sessionPath())?.token !== session.token) continue;
        return sent.result;
      }
      if (!vaultLocked(sent.result)) return sent.result;
      lockedSince ??= Date.now();
      const remaining = lockedSince + UNLOCK_WAIT_MS - Date.now();
      if (remaining <= 0) return sent.result;
      await sleep(Math.min(RETRY_MS, remaining), undefined, { signal });
    }
  } catch (error) {
    // The host's cancellation ends a wait at once.
    return errorResult(signal.aborted ? new BlindDropError("SESSION_CLOSED") : error);
  }
}

/**
 * `agent --team`: one call to the team host. `team.json` is read for each
 * call, so a new `team join` applies without a restart. The probe runs first;
 * if the host cannot be reached the call is not sent. The host's answer comes
 * back unchanged and is never sent again: no app launch, no session file and
 * no unlock wait, since a headless host's lock needs an admin.
 */
async function forwardTeam(link: TeamLink, name: ToolName, input: unknown, signal: AbortSignal): Promise<CallToolResult> {
  let team: TeamFile | undefined;
  try {
    team = readTeamFile();
  } catch (error) {
    return errorResult(signal.aborted ? new BlindDropError("SESSION_CLOSED") : error);
  }
  if (team === undefined) return textError(NOT_JOINED);
  return callTeam(link, team, name, input, signal);
}

/** One call to the team host with `team`'s route and pass; the host's answer, never sent again. */
async function callTeam(link: TeamLink, team: TeamFile, name: ToolName, input: unknown, signal: AbortSignal): Promise<CallToolResult> {
  try {
    const endpoint = await link.reach(team, signal);
    const sent = await send({
      mcpUrl: new URL("/mcp", endpoint.url).href,
      token: endpoint.pass,
      fetch: teamFetch(endpoint),
    }, name, input, signal);
    if (signal.aborted) return errorResult(new BlindDropError("SESSION_CLOSED"));
    // A refused connection after the probe passed: the host went away; nothing was written.
    if (sent.kind === "refused") return errorResult(new BlindDropError("HOST_UNREACHABLE"));
    return sent.result;
  } catch (error) {
    return errorResult(signal.aborted ? new BlindDropError("SESSION_CLOSED") : error);
  }
}

/**
 * The desktop app's Settings → Team check of an invite before it is saved:
 * one `list_connections` call with the invite's route and pass, through the
 * same probe, link and client as each `agent --team` call. HOST_UNREACHABLE
 * when the probe fails; ACCESS_DENIED when the host refuses the pass.
 */
export async function checkTeam(team: TeamFile, signal: AbortSignal): Promise<CallToolResult> {
  const link = new TeamLink();
  try {
    return await callTeam(link, team, "list_connections", {}, signal);
  } finally {
    link.close();
  }
}

/**
 * Serves until stdin ends; every failure is a tool result, never an exit.
 * `team`: the team host's tools (no `request_connection`) and instructions,
 * through this process's own link.
 */
export async function serveAgent(team = false): Promise<void> {
  const stopping = new AbortController();
  const link = team ? new TeamLink() : undefined;
  const server = link !== undefined
    ? createToolServer(
      (name, input, signal) => forwardTeam(link, name, input, AbortSignal.any([signal, stopping.signal])),
      teamAgentInstructions(),
    )
    : createToolServer(
      (name, input, signal) => forward(name, input, AbortSignal.any([signal, stopping.signal])),
      agentInstructions(),
      (input, signal) => forward("request_connection", input, AbortSignal.any([signal, stopping.signal])),
    );
  const transport = new StdioServerTransport(process.stdin, process.stdout, {
    maxBufferSize: MAX_MCP_MESSAGE_BYTES,
  });
  let finish!: () => void;
  const finished = new Promise<void>(resolveFinished => { finish = resolveFinished; });
  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdin.off("end", onInputEnd);
    process.stdin.off("close", onInputEnd);
    if (link !== undefined) {
      process.off("SIGINT", onInputEnd);
      process.off("SIGTERM", onInputEnd);
    }
    stopping.abort();
    await server.close().catch(() => undefined);
    // The SSH forward is this process's child and ends with it.
    link?.close();
    process.stdin.destroy();
    finish();
  };
  const onInputEnd = (): void => { void shutdown(); };
  process.stdin.once("end", onInputEnd);
  process.stdin.once("close", onInputEnd);
  if (link !== undefined) {
    // A signal must still stop the forward child.
    process.once("SIGINT", onInputEnd);
    process.once("SIGTERM", onInputEnd);
  }
  server.server.onclose = () => { void shutdown(); };
  server.server.onerror = () => { process.stderr.write("MCP transport error.\n"); };
  await server.connect(transport);
  await finished;
}
