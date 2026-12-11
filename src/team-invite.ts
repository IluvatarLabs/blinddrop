// The one format of a team invite. The separate `blinddrop-team` host's `member add`
// encodes it and the member client's `team join` decodes it, both with this
// module, so the two cannot disagree. An invite carries the member's pass, so
// it is a secret: it is read from stdin and never from an argument.
//
// Wire form: the prefix, then base64url (no padding) of the UTF-8 JSON
// `{ "v": 1, "name", "pass", "route" }`, one line that survives copying
// through chat, e-mail or a CI secret.

import { isIP } from "node:net";

import { z } from "zod";

import { connectionTrust } from "./auth.js";
import { BlindDropError } from "./errors.js";
import { validateName } from "./vault.js";

export const INVITE_PREFIX = "blinddrop-invite-1.";
/** Far above any real invite, including one carrying a CA chain. */
const MAX_INVITE_BYTES = 64 * 1024;
const MAX_CA_BYTES = 32 * 1024;

/** A member pass: 32 random bytes in base64url, as the team host makes it. */
export const PASS_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The team host's HTTPS address, behind the team's own proxy or tunnel. `url`
 * is an origin (`https://host[:port]`). `ca` is optional PEM text of the
 * certificate authority that signed the proxy's certificate, trusted beside
 * the public roots for calls to the team host only.
 */
export interface HttpsRoute {
  kind: "https";
  url: string;
  ca?: string;
}

/**
 * The team host over SSH: the forward-only account `user` on `host`, its SSH
 * `port`, the host's public key as `type base64` (checked strictly; never
 * learned on first use) and the host's loopback agent port `agentPort`.
 */
export interface SshRoute {
  kind: "ssh";
  user: string;
  host: string;
  port: number;
  hostKey: string;
  agentPort: number;
}

export type TeamRoute = HttpsRoute | SshRoute;

export interface TeamInvite {
  /** The member's name on the team host (an ordinary BlindDrop name). */
  name: string;
  pass: string;
  route: TeamRoute;
}

const NameSchema = z.string().refine(value => {
  try {
    validateName(value);
    return true;
  } catch {
    return false;
  }
});

const HOST_LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
const HOST_NAME = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})*$`);
/** Never starts with "-", so no value can become an ssh option. */
const SSH_USER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/;
const HOST_KEY = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+={0,2}$/;
const Port = z.number().int().min(1).max(65_535);

/** An origin only: HTTPS, no credentials, path, query or fragment. Returns it normalized. */
function httpsOrigin(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.pathname !== "/" ||
      url.search !== "" || url.hash !== "" || value.includes("?") || value.includes("#")) {
    return undefined;
  }
  return url.origin;
}

function validCa(value: string): boolean {
  if (Buffer.byteLength(value, "utf8") > MAX_CA_BYTES) return false;
  try {
    connectionTrust(value);
    return true;
  } catch {
    return false;
  }
}

const HttpsRouteSchema = z
  .object({
    kind: z.literal("https"),
    url: z.string().refine(value => httpsOrigin(value) === value),
    ca: z.string().refine(validCa).optional(),
  })
  .strict();

const SshRouteSchema = z
  .object({
    kind: z.literal("ssh"),
    user: z.string().regex(SSH_USER),
    host: z.string().refine(value => HOST_NAME.test(value) || isIP(value) !== 0),
    port: Port,
    hostKey: z.string().regex(HOST_KEY),
    agentPort: Port,
  })
  .strict();

const RouteSchema = z.discriminatedUnion("kind", [HttpsRouteSchema, SshRouteSchema]);

const InviteSchema = z
  .object({
    v: z.literal(1),
    name: NameSchema,
    pass: z.string().regex(PASS_PATTERN),
    route: RouteSchema,
  })
  .strict();

/** Validates an invite's fields; HTTPS addresses are normalized to their origin first. */
export function validateInvite(value: unknown): TeamInvite {
  const candidate = normalized(value);
  const parsed = InviteSchema.safeParse(candidate);
  if (!parsed.success) throw new BlindDropError("INVALID_INPUT");
  const { name, pass, route } = parsed.data;
  return { name, pass, route: { ...route } };
}

function normalized(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const route = (value as { route?: unknown }).route;
  if (typeof route !== "object" || route === null || (route as { kind?: unknown }).kind !== "https") return value;
  const url = (route as { url?: unknown }).url;
  const origin = typeof url === "string" ? httpsOrigin(url) : undefined;
  return origin === undefined ? value : { ...value, route: { ...route, url: origin } };
}

/** The one-line invite for `team join`. */
export function encodeInvite(invite: TeamInvite): string {
  const checked = validateInvite({ v: 1, ...invite });
  return INVITE_PREFIX + Buffer.from(JSON.stringify({ v: 1, ...checked }), "utf8").toString("base64url");
}

/** Decodes and validates an invite; surrounding whitespace is ignored. */
export function decodeInvite(text: string): TeamInvite {
  if (typeof text !== "string") throw new BlindDropError("INVALID_INPUT");
  const trimmed = text.trim();
  if (Buffer.byteLength(trimmed, "utf8") > MAX_INVITE_BYTES || !trimmed.startsWith(INVITE_PREFIX)) {
    throw new BlindDropError("INVALID_INPUT");
  }
  const body = trimmed.slice(INVITE_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) throw new BlindDropError("INVALID_INPUT");
  const bytes = Buffer.from(body, "base64url");
  if (bytes.toString("base64url") !== body) throw new BlindDropError("INVALID_INPUT");
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new BlindDropError("INVALID_INPUT");
  } finally {
    bytes.fill(0);
  }
  return validateInvite(value);
}
