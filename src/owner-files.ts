// Owner-only files that live beside the vault and in the owner's config
// directory: the settings file, the GUI group sidecar, the use-event log
// reader and the encrypted-archive backup copier. None of this is agent
// reachable and none of it holds a secret value. Nothing here prompts or
// prints.

import { randomBytes, randomInt } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import process from "node:process";

import { z } from "zod";

import { BlindDropError } from "./errors.js";
import { validateName } from "./vault.js";

/** One page load reads the tail twice; keep it bounded and cheap. */
const MAX_LOG_TAIL_BYTES = 4 * 1024 * 1024;
const MAX_UI_BYTES = 4_096;
const MAX_RECENT_VAULTS = 10;
const MAX_VAULT_LOCK_POLICIES = 256;
const MAX_GROUPS = 64;
const MAX_GROUPS_PER_CONNECTION = 16;
export const MAX_ACTIVITY_LIMIT = 2_000;
export const DEFAULT_ACTIVITY_LIMIT = 200;

export interface OwnerSettings {
  appearance: "system" | "light" | "dark";
  sessionPort: number;
  sessionFile: boolean;
  lockOnSleep: boolean;
  lockOnScreenLock: boolean;
  idleLockMinutes: number;
  vaultLockPolicies: Record<string, VaultLockPolicy>;
  openAtLogin: boolean;
  showDockIcon: boolean;
  lastVault: string | null;
  recentVaults: string[];
  lastBackupAt: string | null;
  ui: Record<string, unknown>;
}

export interface VaultLockPolicy {
  lockOnSleep: boolean;
  lockOnScreenLock: boolean;
  idleLockMinutes: 0 | 1 | 5 | 15 | 30 | 60;
}

/**
 * Owner-side group labels for connections. In v0.5.1 connections span multiple
 * vaults, so the sidecar is a single global file in the config directory keyed
 * by connection name, accepting legacy `vault#name` keys for migration. The archive never
 * stores groups and agents never see them.
 */
export interface GroupsMeta {
  version: 1;
  groups: string[];
  connections: Record<string, string[]>;
}

/**
 * One activity entry as the reader returns it. A team host's refusal of a
 * presented member pass (`refusal: true`) carries no grant, connection, tool or
 * HTTP status; it reads as a denied `ACCESS_DENIED`.
 */
export interface UseEventRecord {
  timestamp: string;
  /** Null only for a refusal. */
  grantId: string | null;
  connection: string | null;
  outcome: "success" | "denied" | "blocked" | "failed";
  code: string | null;
  httpStatus: number | null;
  /** Absent in events written before 0.6.2. */
  tool: string | null;
  /** The team member: the caller of a use, or the removed member a refused pass belonged to. Null otherwise. */
  member: { id: string; name: string } | null;
  refusal: boolean;
  /**
   * For a counted refusal record only: how many refusals past the per-minute
   * bound it stands for, and the removed members named among them. Null on
   * every other entry.
   */
  count: number | null;
  members: { id: string; name: string }[] | null;
}

/**
 * A team host's own files in the config directory, written by the separate
 * `blinddrop-team` package: its members (pass hashes only) and its license file. Core
 * never reads their contents; Back Up Setup and Restore Setup carry them.
 */
export const MEMBERS_FILE = "members.json";
export const TEAM_LICENSE_FILE = "team.license";

/**
 * A team member's files in its own config directory (src/team-client.ts): the
 * joined team (route and pass, mode 0600) and the host key its SSH forward
 * checks. They belong to this machine and are never part of a setup.
 */
export const TEAM_CLIENT_FILE = "team.json";
export const TEAM_KNOWN_HOSTS_FILE = "team_known_hosts";

const DYNAMIC_PORT_MIN = 49_152;
const DYNAMIC_PORT_MAX_EXCLUSIVE = 65_536;

export const SETTINGS_DEFAULTS: Omit<OwnerSettings, "sessionPort"> = {
  appearance: "system",
  sessionFile: true,
  lockOnSleep: true,
  lockOnScreenLock: false,
  idleLockMinutes: 0,
  vaultLockPolicies: {},
  openAtLogin: false,
  showDockIcon: true,
  lastVault: null,
  recentVaults: [],
  lastBackupAt: null,
  ui: {},
};

const UiSchema = z
  .record(z.string(), z.unknown())
  .refine((value) => Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_UI_BYTES);

const IdleLockMinutesSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(5),
  z.literal(15),
  z.literal(30),
  z.literal(60),
]);
const VaultNameSchema = z.string().refine((name) => {
  try {
    validateName(name);
    return true;
  } catch {
    return false;
  }
});
const VaultLockPolicySchema = z
  .object({
    lockOnSleep: z.boolean(),
    lockOnScreenLock: z.boolean(),
    idleLockMinutes: IdleLockMinutesSchema,
  })
  .strict();
const VaultLockPoliciesSchema = z
  .record(VaultNameSchema, VaultLockPolicySchema)
  .refine((policies) => Object.keys(policies).length <= MAX_VAULT_LOCK_POLICIES);

/** Every field is optional: a patch and a stored file are validated alike. */
const SettingsSchema = z
  .object({
    appearance: z.enum(["system", "light", "dark"]),
    sessionPort: z.number().int().min(1).max(65_535),
    sessionFile: z.boolean(),
    lockOnSleep: z.boolean(),
    lockOnScreenLock: z.boolean(),
    idleLockMinutes: IdleLockMinutesSchema,
    vaultLockPolicies: VaultLockPoliciesSchema,
    openAtLogin: z.boolean(),
    showDockIcon: z.boolean(),
    lastVault: z.string().min(1).nullable(),
    recentVaults: z.array(z.string().min(1)).max(MAX_RECENT_VAULTS),
    lastBackupAt: z.string().min(1).nullable(),
    ui: UiSchema,
  })
  .partial()
  .strict();

const GroupsSchema = z
  .object({
    version: z.literal(1).optional(),
    groups: z.array(z.string()).max(MAX_GROUPS),
    connections: z.record(z.string(), z.array(z.string()).max(MAX_GROUPS_PER_CONNECTION)),
  })
  .strict();

const MemberSchema = z.object({ id: z.string(), name: z.string() }).strict();

const UseEventSchema = z
  .object({
    timestamp: z.string(),
    grantId: z.string(),
    connection: z.string().nullable(),
    outcome: z.enum(["success", "denied", "blocked", "failed"]),
    code: z.string().nullable(),
    httpStatus: z.number().int().min(100).max(999).nullable().optional(),
    tool: z.enum(["execute_http", "invoke_modal_function"]).optional(),
    member: MemberSchema.optional(),
  })
  .strict();

/** The most removed members one counted refusal record names. */
const MAX_COUNTED_MEMBERS = 32;

/**
 * A refused member pass on a team host: written by `appendRefusal`, never by a
 * broker. A counted record (`count`) stands for the refusals past the
 * per-minute bound, with the removed members named among them.
 */
const RefusalSchema = z
  .object({
    timestamp: z.string(),
    refusal: z.literal(true),
    member: MemberSchema.nullable(),
    count: z.number().int().positive().optional(),
    members: z.array(MemberSchema).max(MAX_COUNTED_MEMBERS).optional(),
  })
  .strict();

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function assertPath(path: string): void {
  if (typeof path !== "string" || path.length === 0 || path.includes("\0")) {
    throw new BlindDropError("INVALID_INPUT");
  }
}

function temporaryPath(path: string): string {
  let nonce: string;
  try {
    nonce = randomBytes(12).toString("hex");
  } catch {
    throw new BlindDropError("INTERNAL_ERROR");
  }
  return join(dirname(path), `.${basename(path)}.${process.pid}.${nonce}.tmp`);
}

/**
 * Publishes an owner metadata file through an exclusive 0600 sibling and one
 * rename, the same way `session-file.ts` and the archive writer publish theirs.
 */
export function writeOwnerFile(path: string, contents: string): void {
  assertPath(path);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  } catch {
    throw new BlindDropError("STORAGE_ERROR");
  }

  const temporary = temporaryPath(path);
  let descriptor: number | undefined;
  let published = false;
  try {
    descriptor = openSync(temporary, "wx", 0o600);
    writeFileSync(descriptor, contents);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, path);
    published = true;
  } catch (error) {
    if (error instanceof BlindDropError) throw error;
    throw new BlindDropError("STORAGE_ERROR");
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original safe error above.
      }
    }
    if (!published) {
      try {
        unlinkSync(temporary);
      } catch {
        // The temporary file may never have been created.
      }
    }
  }
}

export function settingsPath(configDir: string): string {
  return join(configDir, "settings.json");
}

export function groupsPath(configDir: string): string {
  return join(configDir, "groups.json");
}

export function activityLogPath(vaultPath: string): string {
  return `${vaultPath}.events.jsonl`;
}

function defaultSettings(sessionPort?: number): OwnerSettings {
  return {
    ...SETTINGS_DEFAULTS,
    sessionPort: sessionPort ?? randomInt(DYNAMIC_PORT_MIN, DYNAMIC_PORT_MAX_EXCLUSIVE),
    ui: {},
    recentVaults: [],
  };
}

function mergeSettings(base: OwnerSettings, patch: Partial<OwnerSettings>): OwnerSettings {
  const merged: OwnerSettings = { ...base, ...patch };
  merged.recentVaults = [...new Set(merged.recentVaults)].slice(0, MAX_RECENT_VAULTS);
  merged.vaultLockPolicies = { ...merged.vaultLockPolicies };
  merged.ui = { ...merged.ui };
  return merged;
}

/** The stored settings, read without writing; undefined when there is no file. */
export function readStoredSettings(configDir: string): Partial<OwnerSettings> | undefined {
  const path = settingsPath(configDir);
  assertPath(path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw new BlindDropError("STORAGE_ERROR");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BlindDropError("STORAGE_ERROR");
  }
  const parsed = SettingsSchema.safeParse(value);
  if (!parsed.success) {
    throw new BlindDropError("STORAGE_ERROR");
  }
  return parsed.data;
}

/** Missing settings, or a valid legacy file without a port, gets one saved random port. */
export function readSettings(configDir: string): OwnerSettings {
  const stored = readStoredSettings(configDir);
  const generatedPort = stored?.sessionPort === undefined;
  const merged = mergeSettings(defaultSettings(stored?.sessionPort), stored ?? {});
  if (stored === undefined || generatedPort) {
    writeOwnerFile(settingsPath(configDir), `${JSON.stringify(merged)}\n`);
  }
  return merged;
}

/** Validates the owner's patch, merges it over the stored file and republishes. */
export function writeSettings(configDir: string, patch: unknown): OwnerSettings {
  const parsed = SettingsSchema.safeParse(patch);
  if (!parsed.success) {
    throw new BlindDropError("INVALID_INPUT");
  }
  const stored = readStoredSettings(configDir);
  const port = parsed.data.sessionPort ?? stored?.sessionPort;
  const merged = mergeSettings(defaultSettings(port), { ...(stored ?? {}), ...parsed.data });
  writeOwnerFile(settingsPath(configDir), `${JSON.stringify(merged)}\n`);
  return merged;
}

/** A connection group key is `vault#name`; both parts are ordinary names. */
function connectionKeyParts(key: string): [string, string] {
  const parts = key.split("#");
  if (parts.length === 1) return ["default", key];
  if (parts.length !== 2) {
    throw new BlindDropError("INVALID_INPUT");
  }
  return [parts[0], parts[1]];
}

function validateGroups(value: unknown): GroupsMeta {
  const parsed = GroupsSchema.safeParse(value);
  if (!parsed.success) {
    throw new BlindDropError("INVALID_INPUT");
  }
  const groups = parsed.data.groups;
  for (const group of groups) validateName(group);
  if (new Set(groups).size !== groups.length) {
    throw new BlindDropError("INVALID_INPUT");
  }
  const known = new Set(groups);
  const connections: Record<string, string[]> = {};
  for (const [key, assigned] of Object.entries(parsed.data.connections)) {
    const [vault, name] = connectionKeyParts(key);
    validateName(vault);
    validateName(name);
    if (new Set(assigned).size !== assigned.length) {
      throw new BlindDropError("INVALID_INPUT");
    }
    for (const group of assigned) {
      if (!known.has(group)) throw new BlindDropError("INVALID_INPUT");
    }
    connections[key] = [...assigned];
  }
  return { version: 1, groups: [...groups], connections };
}

/** The single global sidecar; a missing one means no groups yet. */
export function readGroups(configDir: string): GroupsMeta {
  const path = groupsPath(configDir);
  assertPath(path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { version: 1, groups: [], connections: {} };
  }
  try {
    return validateGroups(JSON.parse(text));
  } catch {
    throw new BlindDropError("STORAGE_ERROR");
  }
}

export function writeGroups(configDir: string, meta: unknown): GroupsMeta {
  const validated = validateGroups(meta);
  writeOwnerFile(groupsPath(configDir), `${JSON.stringify(validated)}\n`);
  return validated;
}

/** Reads the last {@link MAX_LOG_TAIL_BYTES} of the log, newest event first. */
function tailEvents(logPath: string): UseEventRecord[] {
  assertPath(logPath);
  let descriptor: number | undefined;
  let text: string;
  let truncated: boolean;
  try {
    descriptor = openSync(logPath, "r");
    const size = fstatSync(descriptor).size;
    const start = size > MAX_LOG_TAIL_BYTES ? size - MAX_LOG_TAIL_BYTES : 0;
    const length = size - start;
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const chunk = readSync(descriptor, buffer, read, length - read, start + read);
      if (chunk === 0) break;
      read += chunk;
    }
    text = buffer.subarray(0, read).toString("utf8");
    truncated = start > 0;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw new BlindDropError("STORAGE_ERROR");
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // The read has already produced its result or its safe error.
      }
    }
  }

  const lines = text.split("\n");
  // A tail that started mid-file cut through its first line.
  const first = truncated ? 1 : 0;
  const events: UseEventRecord[] = [];
  for (let index = lines.length - 1; index >= first; index -= 1) {
    const line = lines[index];
    if (line.length === 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = UseEventSchema.safeParse(value);
    if (parsed.success) {
      events.push({
        ...parsed.data,
        httpStatus: parsed.data.httpStatus ?? null,
        tool: parsed.data.tool ?? null,
        member: parsed.data.member ?? null,
        refusal: false,
        count: null,
        members: null,
      });
      continue;
    }
    const refusal = RefusalSchema.safeParse(value);
    if (refusal.success) {
      events.push({
        timestamp: refusal.data.timestamp,
        grantId: null,
        connection: null,
        outcome: "denied",
        code: "ACCESS_DENIED",
        httpStatus: null,
        tool: null,
        member: refusal.data.member,
        refusal: true,
        count: refusal.data.count ?? null,
        members: refusal.data.count === undefined ? null : refusal.data.members ?? [],
      });
    }
  }
  return events;
}

type MemberName = { id: string; name: string };

/**
 * Appends one refusal record: a team host refused a presented member pass
 * before anything else. `member` is the removed member the pass belonged to,
 * when the admission function knows it. `counted` makes it the record of the
 * refusals past the bound (see {@link RefusalLog}). One synchronous append, as
 * a broker writes its use events.
 */
export function appendRefusal(
  logPath: string,
  member: MemberName | null,
  counted?: { count: number; members: MemberName[] },
): void {
  assertPath(logPath);
  const record = {
    timestamp: new Date().toISOString(),
    refusal: true as const,
    member: member === null ? null : { id: member.id, name: member.name },
    ...(counted === undefined ? {} : {
      count: counted.count,
      members: counted.members.map(named => ({ id: named.id, name: named.name })),
    }),
  };
  if (!RefusalSchema.safeParse(record).success) throw new BlindDropError("INVALID_INPUT");
  let descriptor: number | undefined;
  try {
    descriptor = openSync(logPath, fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_WRONLY, 0o600);
    if (process.platform !== "win32") fchmodSync(descriptor, 0o600);
    writeSync(descriptor, `${JSON.stringify(record)}\n`, undefined, "utf8");
  } catch {
    throw new BlindDropError("STORAGE_ERROR");
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // The append has already produced its result or its safe error.
      }
    }
  }
}

/**
 * Refusal records written per minute for a whole team listener. A team host
 * reachable from the internet gets bad passes from anyone, so the log is
 * bounded: 10 records a minute show the pattern and its first named members,
 * and a flood adds at most 11 records (about 1.3 KB) a minute, under 2 MB a
 * day, instead of one record per request.
 */
export const REFUSAL_RECORDS_PER_MINUTE = 10;
const REFUSAL_WINDOW_MS = 60_000;

/**
 * The team listener's refusal log. Within a minute (from the first refusal
 * after the last minute ended) the first {@link REFUSAL_RECORDS_PER_MINUTE}
 * refusals are written one record each; the rest are only counted, and the
 * count, with the removed members named among them, is written as one record
 * when the minute ends or the runtime closes. A write failure is reported on
 * stderr; it never changes the refusal itself.
 */
export class RefusalLog {
  private windowEnd = 0;
  private written = 0;
  private counted = 0;
  private readonly named = new Map<string, MemberName>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly logPath: string) {}

  refused(member: MemberName | null): void {
    const now = performance.now();
    if (now >= this.windowEnd) {
      this.flush();
      this.windowEnd = now + REFUSAL_WINDOW_MS;
      this.written = 0;
    }
    if (this.written < REFUSAL_RECORDS_PER_MINUTE) {
      this.written += 1;
      this.write(member);
      return;
    }
    this.counted += 1;
    if (member !== null && !this.named.has(member.id) && this.named.size < MAX_COUNTED_MEMBERS) {
      this.named.set(member.id, { id: member.id, name: member.name });
    }
    if (this.timer === undefined) {
      this.timer = setTimeout(() => this.flush(), Math.max(0, this.windowEnd - now));
      this.timer.unref();
    }
  }

  /** Writes the pending count, if any, as one record. */
  flush(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.counted === 0) return;
    const counted = { count: this.counted, members: [...this.named.values()] };
    this.counted = 0;
    this.named.clear();
    this.write(null, counted);
  }

  private write(member: MemberName | null, counted?: { count: number; members: MemberName[] }): void {
    try {
      appendRefusal(this.logPath, member, counted);
    } catch {
      try {
        process.stderr.write("BlindDrop warning: refusal log write failed.\n");
      } catch {
        // No further safe reporting channel is available.
      }
    }
  }
}

export function readActivity(
  logPath: string,
  options: { connection?: string; limit: number },
): UseEventRecord[] {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 ||
      options.limit > MAX_ACTIVITY_LIMIT) {
    throw new BlindDropError("INVALID_INPUT");
  }
  const events = options.connection === undefined
    ? tailEvents(logPath)
    : tailEvents(logPath).filter((event) => event.connection === options.connection);
  return events.slice(0, options.limit);
}

/** The newest event per connection, for the list's `lastUsed`/`lastOutcome`. */
export function lastUse(logPath: string): Map<string, { timestamp: string; outcome: string }> {
  const latest = new Map<string, { timestamp: string; outcome: string }>();
  for (const event of tailEvents(logPath)) {
    if (event.connection === null || latest.has(event.connection)) continue;
    latest.set(event.connection, { timestamp: event.timestamp, outcome: event.outcome });
  }
  return latest;
}

/** A running session keeps its own append descriptor; that is accepted. */
export function clearActivity(logPath: string): void {
  assertPath(logPath);
  try {
    truncateSync(logPath, 0);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw new BlindDropError("STORAGE_ERROR");
  }
}

/** Copies the encrypted archive bytes; it never decrypts and never overwrites. */
export function backupVault(vaultPath: string, targetPath: string): { path: string; size: number } {
  assertPath(vaultPath);
  assertPath(targetPath);

  let archive: Buffer;
  try {
    archive = readFileSync(vaultPath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new BlindDropError("VAULT_NOT_FOUND");
    throw new BlindDropError("STORAGE_ERROR");
  }

  let descriptor: number | undefined;
  let created = false;
  let published = false;
  try {
    descriptor = openSync(targetPath, "wx", 0o600);
    created = true;
    writeFileSync(descriptor, archive);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    published = true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") throw new BlindDropError("VAULT_EXISTS");
    throw new BlindDropError("STORAGE_ERROR");
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original safe error above.
      }
    }
    if (created && !published) {
      try {
        unlinkSync(targetPath);
      } catch {
        // A partial copy that cannot be removed is reported by its own error.
      }
    }
  }

  return { path: targetPath, size: archive.length };
}

/**
 * Standard XDG autostart `.desktop` path on Linux: `$XDG_CONFIG_HOME/autostart/blinddrop.desktop`
 * when `$XDG_CONFIG_HOME` is an absolute path, else `<home>/.config/autostart/blinddrop.desktop`.
 */
export function linuxAutostartPath(
  env: NodeJS.ProcessEnv = process.env,
  fallbackHome: string = homedir(),
): string {
  const xdg = env.XDG_CONFIG_HOME;
  const configBase = typeof xdg === "string" && xdg.length > 0 && isAbsolute(xdg)
    ? xdg
    : join(env.HOME || fallbackHome, ".config");
  return join(configBase, "autostart", "blinddrop.desktop");
}

function desktopExecValue(execPath: string): string {
  if (typeof execPath !== "string" || execPath.length === 0 || /[\u0000-\u001f\u007f]/u.test(execPath)) {
    throw new BlindDropError("INVALID_INPUT");
  }
  const fieldEscaped = execPath.replaceAll("%", "%%");
  if (!/[\s"'\\><~|&;$*?#()`]/u.test(fieldEscaped)) {
    return fieldEscaped;
  }
  // Freedesktop Desktop Entry spec applies two unescaping passes in order:
  // (1) key-file string unescaping, then (2) Exec quoted-argument unescaping.
  const execQuoted = `"${fieldEscaped.replace(/[\\"`$]/gu, (char) => `\\${char}`)}"`;
  return execQuoted.replaceAll("\\", "\\\\");
}

/**
 * Writes or removes the Linux XDG autostart `.desktop` entry for BlindDrop.
 * Disabling never creates parent directories and succeeds if the file is absent.
 */
export function syncLinuxAutostart(
  enabled: boolean,
  execPath: string,
  env: NodeJS.ProcessEnv = process.env,
  fallbackHome: string = homedir(),
): string {
  const path = linuxAutostartPath(env, fallbackHome);
  if (!enabled) {
    try {
      unlinkSync(path);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw new BlindDropError("STORAGE_ERROR");
    }
    return path;
  }
  const contents = [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    "Name=BlindDrop",
    "Comment=Local encrypted credentials for authorized agent requests",
    `Exec=${desktopExecValue(execPath)}`,
    "Icon=blinddrop",
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
  try {
    if (readFileSync(path, "utf8") === contents) return path;
  } catch {
    // Missing or unreadable file: write it fresh below.
  }
  writeOwnerFile(path, contents);
  return path;
}
