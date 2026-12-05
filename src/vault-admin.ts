// Owner operations shared by the terminal CLI and the owner UI server. Every
// function here takes the passphrase the caller already holds; nothing in this
// module prompts, prints, or opens a browser.

import { connectionContext, migrateConnections, writeConnections, type ConnectionContext } from "./connection-store.js";
import { BlindDropError } from "./errors.js";
import type { Recipe } from "./recipes.js";
import {
  connectionSecretRefs,
  DEFAULT_FIELD_ID,
  DEFAULT_VAULT_NAME,
  parseSecretRef,
  resolveValue,
  qualifyConnection,
} from "./references.js";
import type {
  Authentication,
  Connection,
  Field,
  Secret,
  VaultData,
} from "./types.js";
import {
  loadVault,
  saveVault,
  validateConnection,
  validateName,
  validateSecretReference,
} from "./vault.js";

/** A single-value owner secret: the shape the CLI and its `.env` batch create. */
function singleFieldSecret(value: string): Secret {
  return {
    type: "api-key",
    fields: {
      [DEFAULT_FIELD_ID]: { value, label: "Value", masked: true, multiline: false },
    },
    enabled: true,
  };
}


export interface ListedMetadata {
  secrets: { name: string; enabled: boolean }[];
  connections: {
    name: string;
    origin: string;
    authType: string;
    allowPrivate: boolean;
    enabled: boolean;
  }[];
}

/** One owner write may carry a whole .env file, not an unbounded import. */
const MAX_SECRET_BATCH = 64;

export interface ConnectionSetOptions {
  origin: string;
  auth: string;
  secret?: string;
  usernameSecret?: string;
  passwordSecret?: string;
  field?: string;
  allowPrivate?: boolean;
}

/**
 * Validates a reference and, when it targets the default vault this admin
 * command manages, requires it to resolve to an enabled, nonempty field. A
 * reference into another vault cannot be checked here (that vault may be
 * locked); the runtime enforces it when a session opens.
 */
function requireAvailableSecretRef(vault: VaultData, reference: string | undefined): string {
  if (reference === undefined) {
    throw new BlindDropError("INVALID_INPUT");
  }
  validateSecretReference(reference);
  const ref = parseSecretRef(reference, DEFAULT_VAULT_NAME);
  if (
    ref.vault === DEFAULT_VAULT_NAME &&
    resolveValue(new Map([[DEFAULT_VAULT_NAME, vault]]), ref) === undefined
  ) {
    throw new BlindDropError("SECRET_NOT_FOUND");
  }
  return reference;
}

/** Stores a batch into the loaded snapshot so one save publishes all of it. */
function applySecrets(vault: VaultData, secrets: Record<string, string>): void {
  const entries = Object.entries(secrets);
  if (entries.length > MAX_SECRET_BATCH) {
    throw new BlindDropError("INVALID_INPUT");
  }
  for (const [name, value] of entries) {
    validateName(name);
    if (typeof value !== "string" || value.length === 0) {
      throw new BlindDropError("INVALID_INPUT");
    }
    vault.secrets[name] = singleFieldSecret(value);
  }
}

function requireConnectionSecrets(vault: VaultData, connection: Connection): void {
  for (const ref of connectionSecretRefs(connection)) {
    if (ref.vault === DEFAULT_VAULT_NAME && resolveValue(new Map([[DEFAULT_VAULT_NAME, vault]]), ref) === undefined) {
      throw new BlindDropError("SECRET_NOT_FOUND");
    }
  }
}

function parseConnection(vault: VaultData, options: ConnectionSetOptions): Connection {
  let auth: Authentication;

  if (options.auth === "basic") {
    if (options.secret !== undefined || options.field !== undefined) {
      throw new BlindDropError("INVALID_INPUT");
    }
    auth = {
      type: "basic",
      ...(options.usernameSecret === undefined ? {} : {
        usernameSecret: requireAvailableSecretRef(vault, options.usernameSecret)
      }),
      ...(options.passwordSecret === undefined ? {} : {
        passwordSecret: requireAvailableSecretRef(vault, options.passwordSecret)
      })
    };
  } else {
    if (options.usernameSecret !== undefined || options.passwordSecret !== undefined) {
      throw new BlindDropError("INVALID_INPUT");
    }
    const secret = requireAvailableSecretRef(vault, options.secret);

    if (options.auth === "bearer") {
      if (options.field !== undefined) {
        throw new BlindDropError("INVALID_INPUT");
      }
      auth = { type: "bearer", secret };
    } else if (options.auth === "header" || options.auth === "query") {
      if (options.field === undefined) {
        throw new BlindDropError("INVALID_INPUT");
      }
      auth = { type: options.auth, secret, name: options.field };
    } else {
      throw new BlindDropError("INVALID_INPUT");
    }
  }

  return validateConnection({
    origin: options.origin,
    auth,
    allowPrivate: options.allowPrivate === true,
    enabled: true
  });
}

export function listMetadata(vault: VaultData, connections = vault.connections): ListedMetadata {
  return {
    secrets: Object.entries(vault.secrets)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, item]) => ({ name, enabled: item.enabled })),
    connections: Object.entries(connections)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, item]) => ({
        name,
        origin: item.origin,
        authType: item.auth.type,
        allowPrivate: item.allowPrivate,
        enabled: item.enabled
      }))
  };
}

export function setSecret(
  vaultPath: string,
  passphrase: string,
  name: string,
  value: string,
): void {
  validateName(name);
  const vault = loadVault(vaultPath, passphrase);
  vault.secrets[name] = singleFieldSecret(value);
  saveVault(vaultPath, vault, passphrase);
}

/** One load and one save for a whole batch, so agents see it all at once. */
export function setSecrets(
  vaultPath: string,
  passphrase: string,
  secrets: Record<string, string>,
): void {
  const vault = loadVault(vaultPath, passphrase);
  applySecrets(vault, secrets);
  saveVault(vaultPath, vault, passphrase);
}

export function enableSecret(vaultPath: string, passphrase: string, name: string): void {
  validateName(name);
  const vault = loadVault(vaultPath, passphrase);
  if (!Object.hasOwn(vault.secrets, name)) {
    throw new BlindDropError("SECRET_NOT_FOUND");
  }
  vault.secrets[name].enabled = true;
  saveVault(vaultPath, vault, passphrase);
}

export function disableSecret(vaultPath: string, passphrase: string, name: string): void {
  validateName(name);
  const vault = loadVault(vaultPath, passphrase);
  if (!Object.hasOwn(vault.secrets, name)) {
    throw new BlindDropError("SECRET_NOT_FOUND");
  }
  vault.secrets[name].enabled = false;
  saveVault(vaultPath, vault, passphrase);
}

export function removeSecret(vaultPath: string, passphrase: string, name: string): void {
  validateName(name);
  const { vault, connections, context } = migrateConnections(vaultPath, passphrase);
  if (!Object.hasOwn(vault.secrets, name)) {
    throw new BlindDropError("SECRET_NOT_FOUND");
  }
  if (Object.values(connections).some(connection => connectionSecretRefs(connection, context.vaultName)
    .some(ref => ref.vault === context.vaultName && ref.secret === name))) {
    throw new BlindDropError("INVALID_INPUT");
  }
  delete vault.secrets[name];
  saveVault(vaultPath, vault, passphrase);
}

export function setConnection(
  vaultPath: string, passphrase: string, name: string, options: ConnectionSetOptions,
): void {
  const vault = loadVault(vaultPath, passphrase);
  importConnection(vaultPath, passphrase, name, parseConnection(vault, options));
}

/** Save secret values first; publish their reference-only connection afterward. */
export function importConnection(
  vaultPath: string, passphrase: string, name: string, definition: unknown,
  secrets?: Record<string, string>,
): void {
  validateName(name);
  const imported = validateConnection(definition);
  const { vault, connections, context } = migrateConnections(vaultPath, passphrase);
  if (secrets !== undefined) applySecrets(vault, secrets);
  requireConnectionSecrets(vault, imported);
  const qualified = qualifyConnection(vault, context.vaultName, imported);
  if (secrets !== undefined) saveVault(vaultPath, vault, passphrase);
  connections[name] = qualified;
  writeConnections(context.path, connections);
}

function changeConnection(vaultPath: string, passphrase: string, name: string, enabled?: boolean): void {
  validateName(name);
  const { connections, context } = migrateConnections(vaultPath, passphrase);
  if (!Object.hasOwn(connections, name)) throw new BlindDropError("CONNECTION_NOT_FOUND");
  if (enabled === undefined) delete connections[name];
  else connections[name].enabled = enabled;
  writeConnections(context.path, connections);
}

export function enableConnection(vaultPath: string, passphrase: string, name: string): void {
  changeConnection(vaultPath, passphrase, name, true);
}
export function disableConnection(vaultPath: string, passphrase: string, name: string): void {
  changeConnection(vaultPath, passphrase, name, false);
}
export function removeConnection(vaultPath: string, passphrase: string, name: string): void {
  changeConnection(vaultPath, passphrase, name);
}

export function changePassphrase(
  vaultPath: string,
  currentPassphrase: string,
  newPassphrase: string,
): void {
  const vault = loadVault(vaultPath, currentPassphrase);
  saveVault(vaultPath, vault, newPassphrase);
}

// --- v0.5.1 typed multi-field secrets and vault-qualified connections ---

/** One field of a typed secret as the owner submits it; an omitted value on a
 *  replace keeps the current stored value for that field id. */
export interface FieldInput {
  value?: string;
  label: string;
  masked: boolean;
  multiline: boolean;
}

/** An `.env` line becomes an api-key secret with a single `token` field, the
 *  archetype's default field; a bare reference resolves to it. */
function tokenSecret(value: string): Secret {
  return {
    type: "api-key",
    fields: { token: { value, label: "Token", masked: true, multiline: false } },
    enabled: true,
  };
}

function applyEnvSecrets(vault: VaultData, secrets: Record<string, string>): void {
  const entries = Object.entries(secrets);
  if (entries.length > MAX_SECRET_BATCH) {
    throw new BlindDropError("INVALID_INPUT");
  }
  for (const [name, value] of entries) {
    validateName(name);
    if (typeof value !== "string" || value.length === 0) {
      throw new BlindDropError("INVALID_INPUT");
    }
    vault.secrets[name] = tokenSecret(value);
  }
}

/**
 * Creates or replaces a typed, multi-field secret. Each field's label/masked/
 * multiline come from the submission; an omitted value keeps the current stored
 * value for that field id (so the page can edit metadata without re-entering
 * the secret). The full field set defines the secret; a field left out of the
 * submission is dropped. `saveVault` performs the deep field-id/label/value/
 * type/count validation.
 */
export interface TypedSecretInput {
  type: string;
  fields: Record<string, FieldInput>;
}

/** Build/replace a typed secret in memory. Omitted field values keep the current value. */
function applyTypedSecret(vault: VaultData, name: string, input: TypedSecretInput): void {
  validateName(name);
  const existing = Object.hasOwn(vault.secrets, name) ? vault.secrets[name] : undefined;
  const nextFields: Record<string, Field> = {};
  for (const [id, spec] of Object.entries(input.fields)) {
    const kept = existing !== undefined && Object.hasOwn(existing.fields, id)
      ? existing.fields[id].value
      : undefined;
    const value = spec.value !== undefined ? spec.value : kept;
    if (value === undefined) {
      throw new BlindDropError("INVALID_INPUT");
    }
    nextFields[id] = { value, label: spec.label, masked: spec.masked, multiline: spec.multiline };
  }
  vault.secrets[name] = { type: input.type, fields: nextFields, enabled: existing?.enabled ?? true };
}

/** Apply a batch of typed secrets in memory (used when a connection is created with inline secrets). */
function applyTypedSecrets(vault: VaultData, secrets: Record<string, TypedSecretInput>): void {
  const entries = Object.entries(secrets);
  if (entries.length > MAX_SECRET_BATCH) {
    throw new BlindDropError("INVALID_INPUT");
  }
  for (const [name, spec] of entries) {
    applyTypedSecret(vault, name, spec);
  }
}

/**
 * The owner page's secret save. Stored fields the request neither lists nor
 * names in `remove` are kept, so a field written after the page loaded (an
 * OAuth grant from Save and connect) survives a save from an older view.
 */
export function setSecretTyped(
  vaultPath: string,
  passphrase: string,
  name: string,
  type: string,
  fields: Record<string, FieldInput>,
  remove: readonly string[] = [],
): void {
  const vault = loadVault(vaultPath, passphrase);
  const merged: Record<string, FieldInput> = { ...fields };
  const existing = Object.hasOwn(vault.secrets, name) ? vault.secrets[name] : undefined;
  for (const [id, field] of Object.entries(existing?.fields ?? {})) {
    if (!Object.hasOwn(merged, id) && !remove.includes(id)) {
      merged[id] = { label: field.label, masked: field.masked, multiline: field.multiline };
    }
  }
  applyTypedSecret(vault, name, { type, fields: merged });
  saveVault(vaultPath, vault, passphrase);
}

/** Removes one field from a secret; the last field cannot be removed (a secret
 *  needs at least one field). Any connection reference to the removed field
 *  becomes unresolvable and is surfaced as a missing reference. */
export function removeSecretField(
  vaultPath: string,
  passphrase: string,
  name: string,
  fieldId: string,
): void {
  validateName(name);
  const vault = loadVault(vaultPath, passphrase);
  if (!Object.hasOwn(vault.secrets, name)) {
    throw new BlindDropError("SECRET_NOT_FOUND");
  }
  const secret = vault.secrets[name];
  if (!Object.hasOwn(secret.fields, fieldId)) {
    throw new BlindDropError("SECRET_NOT_FOUND");
  }
  if (Object.keys(secret.fields).length <= 1) {
    throw new BlindDropError("INVALID_INPUT");
  }
  delete secret.fields[fieldId];
  saveVault(vaultPath, vault, passphrase);
}

/** Each `.env` entry becomes an api-key secret with a `token` field, in one write. */
export function importEnvSecrets(
  vaultPath: string,
  passphrase: string,
  secrets: Record<string, string>,
): void {
  const vault = loadVault(vaultPath, passphrase);
  applyEnvSecrets(vault, secrets);
  saveVault(vaultPath, vault, passphrase);
}

/** Recipe shape extended with optional key-creation URL and standard `.env` variable names. */
export type EnvRecipe = Recipe & {
  keyUrl?: string;
  env?: Record<string, readonly string[]>;
};

export interface MatchedEnvConnection {
  recipe: string;
  name: string;
  service: string;
  origin: string;
  /** Bundle field id -> matched `.env` variable name (most common alias first). */
  fields: Record<string, string>;
  /** Matched `.env` variable names consumed by this connection, in bundle field order. */
  variables: string[];
}

export interface ImportEnvConnectionInput {
  recipe: string;
  name: string;
  values: Record<string, string>;
}

/**
 * Whether a bundled recipe needs nothing from the owner except its credentials
 * and can therefore be offered as a ready connection during `.env` import:
 * visible, non-custom, fixed default HTTPS origin without template placeholders,
 * no OAuth consent, no Modal target, no client TLS, a self-contained
 * auth config, and `env` variable names for every required credential field.
 */
export function envEligibleRecipe(recipe: EnvRecipe): boolean {
  if (recipe.hidden === true || recipe.group === "custom") return false;
  if (recipe.consent !== undefined || recipe.modal !== undefined) return false;
  if (recipe.originTemplate !== undefined) return false;
  if (typeof recipe.origin !== "string" || recipe.origin.length === 0 || /[{}<>]/.test(recipe.origin)) {
    return false;
  }
  try {
    const parsed = new URL(recipe.origin);
    if (
      parsed.protocol !== "https:" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== "" ||
      parsed.origin === "null"
    ) {
      return false;
    }
  } catch {
    return false;
  }

  const envMap = recipe.env;
  if (envMap === undefined || typeof envMap !== "object" || Array.isArray(envMap)) return false;

  const fields = recipe.bundle?.fields;
  if (!Array.isArray(fields)) return false;
  const fieldIds = new Set(fields.map(field => field.id));

  const slots = recipe.slots;
  if (slots === undefined || typeof slots !== "object" || Array.isArray(slots)) return false;
  for (const [slotKey, fieldId] of Object.entries(slots)) {
    if (slotKey.startsWith("tls.") || !fieldIds.has(fieldId)) return false;
  }

  const required = fields.filter(field => field.role === "credential" && !field.optional);
  if (required.length === 0) return false;
  const requiredIds = new Set(required.map(field => field.id));
  for (const field of required) {
    const aliases = Object.hasOwn(envMap, field.id) ? envMap[field.id] : undefined;
    if (!Array.isArray(aliases) || !aliases.some(alias => typeof alias === "string" && alias.length > 0)) {
      return false;
    }
  }

  const auth = recipe.auth;
  if (auth === undefined || typeof auth.type !== "string") return false;
  switch (auth.type) {
    case "bearer":
      return typeof slots.secret === "string" && requiredIds.has(slots.secret);
    case "header":
    case "query":
      return typeof auth.name === "string" && auth.name.length > 0 &&
        typeof slots.secret === "string" && requiredIds.has(slots.secret);
    case "basic":
      return (typeof slots.usernameSecret === "string" && requiredIds.has(slots.usernameSecret)) ||
        (typeof slots.passwordSecret === "string" && requiredIds.has(slots.passwordSecret));
    case "bindings": {
      if (!Array.isArray(auth.bindings) || auth.bindings.length === 0) return false;
      return auth.bindings.every((binding: unknown, index: number) => {
        if (binding === null || typeof binding !== "object") return false;
        const item = binding as Record<string, unknown>;
        const slotField = slots[`bindings.${index}`];
        if (typeof slotField !== "string" || !requiredIds.has(slotField)) return false;
        if (item.in === "path") {
          return typeof item.prefix === "string" && item.prefix.startsWith("/");
        }
        return (item.in === "header" || item.in === "query" || item.in === "json" || item.in === "form") &&
          typeof item.name === "string" && item.name.length > 0;
      });
    }
    case "aws-sigv4":
      return typeof auth.region === "string" && auth.region.length > 0 &&
        typeof auth.service === "string" && auth.service.length > 0 &&
        typeof slots.accessKeyIdSecret === "string" && requiredIds.has(slots.accessKeyIdSecret) &&
        typeof slots.secretAccessKeySecret === "string" && requiredIds.has(slots.secretAccessKeySecret);
    default:
      return false;
  }
}

/**
 * Matches parsed `.env` variable names (case-exact, never inspecting values)
 * against eligible bundled recipes. For each field, aliases in `recipe.env[id]`
 * are tried in order (most common first); each variable is claimed by at most
 * one suggested connection. Partial matches stay unmatched as plain secrets.
 */
export function matchEnvRecipes(
  parsed: Readonly<Record<string, string | undefined>>,
  recipes: readonly EnvRecipe[],
): MatchedEnvConnection[] {
  const nonEmpty = new Map<string, string>();
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "string" && value.length > 0) nonEmpty.set(key, value);
  }
  if (nonEmpty.size === 0) return [];

  const claimed = new Set<string>();
  const matches: MatchedEnvConnection[] = [];

  for (const recipe of recipes) {
    if (!envEligibleRecipe(recipe)) continue;
    const envMap = recipe.env!;
    const required = recipe.bundle.fields.filter(field => field.role === "credential" && !field.optional);
    const fieldVars: Record<string, string> = {};
    const variables: string[] = [];
    const localClaimed = new Set<string>();
    let complete = true;

    for (const field of required) {
      const aliases = envMap[field.id];
      const hit = Array.isArray(aliases)
        ? aliases.find(name => typeof name === "string" && nonEmpty.has(name) && !claimed.has(name) && !localClaimed.has(name))
        : undefined;
      if (hit === undefined) {
        complete = false;
        break;
      }
      fieldVars[field.id] = hit;
      variables.push(hit);
      localClaimed.add(hit);
    }
    if (!complete) continue;

    for (const field of recipe.bundle.fields) {
      if (Object.hasOwn(fieldVars, field.id)) continue;
      const aliases = Object.hasOwn(envMap, field.id) ? envMap[field.id] : undefined;
      if (!Array.isArray(aliases)) continue;
      const hit = aliases.find(name => typeof name === "string" && nonEmpty.has(name) && !claimed.has(name) && !localClaimed.has(name));
      if (hit !== undefined) {
        fieldVars[field.id] = hit;
        variables.push(hit);
        localClaimed.add(hit);
      }
    }

    for (const variable of localClaimed) claimed.add(variable);
    matches.push({
      recipe: recipe.id,
      name: recipe.id,
      service: recipe.name,
      origin: recipe.origin,
      fields: fieldVars,
      variables,
    });
  }

  return matches;
}

function buildEnvConnection(
  recipe: EnvRecipe,
  vaultName: string,
  secretName: string,
  values: Record<string, string>,
): { secret: TypedSecretInput; definition: Connection } {
  const bundleFields = new Map(recipe.bundle.fields.map(field => [field.id, field]));
  const fields: Record<string, FieldInput> = {};

  for (const [fieldId, value] of Object.entries(values)) {
    const spec = bundleFields.get(fieldId);
    if (spec === undefined || typeof value !== "string" || value.length === 0) {
      throw new BlindDropError("INVALID_INPUT");
    }
    fields[fieldId] = {
      value,
      label: spec.label,
      masked: spec.masked,
      multiline: spec.multiline,
    };
  }
  for (const spec of recipe.bundle.fields) {
    if (spec.role === "credential" && !spec.optional && !Object.hasOwn(fields, spec.id)) {
      throw new BlindDropError("INVALID_INPUT");
    }
  }

  const ref = (fieldId: string): string => `${vaultName}#${secretName}#${fieldId}`;
  const slots = recipe.slots;
  let auth: Authentication;
  switch (recipe.auth.type) {
    case "bearer":
      auth = { type: "bearer", secret: ref(slots.secret) };
      break;
    case "header":
      auth = { type: "header", name: String(recipe.auth.name), secret: ref(slots.secret) };
      break;
    case "query":
      auth = { type: "query", name: String(recipe.auth.name), secret: ref(slots.secret) };
      break;
    case "basic":
      auth = {
        type: "basic",
        ...(typeof slots.usernameSecret === "string" && Object.hasOwn(fields, slots.usernameSecret)
          ? { usernameSecret: ref(slots.usernameSecret) }
          : {}),
        ...(typeof slots.passwordSecret === "string" && Object.hasOwn(fields, slots.passwordSecret)
          ? { passwordSecret: ref(slots.passwordSecret) }
          : {}),
      };
      break;
    case "bindings": {
      const rawBindings = recipe.auth.bindings as Record<string, unknown>[];
      auth = {
        type: "bindings",
        bindings: rawBindings.map((item, index) => {
          const fieldId = slots[`bindings.${index}`];
          if (typeof fieldId !== "string" || !Object.hasOwn(fields, fieldId)) {
            throw new BlindDropError("INVALID_INPUT");
          }
          const secret = ref(fieldId);
          if (item.in === "path") {
            return {
              in: "path" as const,
              prefix: String(item.prefix ?? ""),
              secret,
              ...(typeof item.suffix === "string" && item.suffix.length > 0 ? { suffix: item.suffix } : {}),
            };
          }
          return {
            in: item.in as "header" | "query" | "json" | "form",
            name: String(item.name ?? ""),
            secret,
            ...(typeof item.prefix === "string" && item.prefix.length > 0 ? { prefix: item.prefix } : {}),
            ...(typeof item.suffix === "string" && item.suffix.length > 0 ? { suffix: item.suffix } : {}),
          };
        }),
      };
      break;
    }
    case "aws-sigv4":
      auth = {
        type: "aws-sigv4",
        accessKeyIdSecret: ref(slots.accessKeyIdSecret),
        secretAccessKeySecret: ref(slots.secretAccessKeySecret),
        ...(typeof slots.sessionTokenSecret === "string" && Object.hasOwn(fields, slots.sessionTokenSecret)
          ? { sessionTokenSecret: ref(slots.sessionTokenSecret) }
          : {}),
        region: String(recipe.auth.region),
        service: String(recipe.auth.service),
      };
      break;
    default:
      throw new BlindDropError("INVALID_INPUT");
  }

  const definition = validateConnection({
    origin: recipe.origin,
    auth,
    allowPrivate: false,
    enabled: true,
    recipe: recipe.id,
  });
  return {
    secret: { type: recipe.bundle.type, fields },
    definition,
  };
}

/**
 * Validates, then writes, a `.env` import batch containing ready template
 * connections (each with its shaped typed credential bundle) and optional
 * plain `api-key` secrets. Refuses before any write if any connection or
 * connection-secret name collides with existing records or duplicates within
 * the batch, or if any value or recipe fails validation. It then saves the
 * vault and, when the batch has connections, writes `connections.json`: two
 * separate file replacements, so a failure in the second leaves the new
 * secrets saved without their connections.
 */
export function importEnvBatch(
  vaultPath: string,
  passphrase: string,
  vaultName: string,
  secrets: Record<string, string>,
  incomingConnections: readonly ImportEnvConnectionInput[],
  recipes: readonly EnvRecipe[],
  context: ConnectionContext = connectionContext(vaultPath),
): void {
  validateName(vaultName);
  const plainEntries = Object.entries(secrets);
  if (plainEntries.length + incomingConnections.length > MAX_SECRET_BATCH) {
    throw new BlindDropError("INVALID_INPUT");
  }

  const { vault, connections } = migrateConnections(vaultPath, passphrase, context);
  const batchConnNames = new Set<string>();
  const batchSecretNames = new Set<string>();

  for (const [name, value] of plainEntries) {
    validateName(name);
    if (typeof value !== "string" || value.length === 0) {
      throw new BlindDropError("INVALID_INPUT");
    }
    batchSecretNames.add(name);
  }

  const localVaults = new Map([[vaultName, vault]]);
  for (const entry of incomingConnections) {
    validateName(entry.name);
    if (batchConnNames.has(entry.name) || Object.hasOwn(connections, entry.name)) {
      throw new BlindDropError("INVALID_INPUT");
    }
    if (batchSecretNames.has(entry.name) || Object.hasOwn(vault.secrets, entry.name)) {
      throw new BlindDropError("INVALID_INPUT");
    }
    const recipe = recipes.find(item => item.id === entry.recipe);
    if (recipe === undefined || !envEligibleRecipe(recipe)) {
      throw new BlindDropError("INVALID_INPUT");
    }
    const built = buildEnvConnection(recipe, vaultName, entry.name, entry.values);
    applyTypedSecret(vault, entry.name, built.secret);
    const qualified = qualifyConnection(vault, vaultName, built.definition);
    for (const ref of connectionSecretRefs(qualified, vaultName)) {
      if (ref.vault === vaultName && resolveValue(localVaults, ref) === undefined) {
        throw new BlindDropError("SECRET_NOT_FOUND");
      }
    }
    connections[entry.name] = qualified;
    batchConnNames.add(entry.name);
    batchSecretNames.add(entry.name);
  }

  for (const [name, value] of plainEntries) {
    vault.secrets[name] = tokenSecret(value);
  }

  saveVault(vaultPath, vault, passphrase);
  if (incomingConnections.length > 0) {
    writeConnections(context.path, connections);
  }
}

/**
 * Validates and qualifies references against the selected secret vault. Inline
 * secrets are saved first, then the reference-only definition is published in
 * owner configuration. References into other vaults are checked at session use.
 */
export function setConnectionQualified(
  vaultPath: string,
  passphrase: string,
  vaultName: string,
  name: string,
  definition: unknown,
  secrets?: Record<string, TypedSecretInput>,
  context: ConnectionContext = connectionContext(vaultPath),
): void {
  validateName(name);
  validateName(vaultName);
  const validated = validateConnection(definition);
  const { vault, connections } = migrateConnections(vaultPath, passphrase, context);
  if (secrets !== undefined) {
    applyTypedSecrets(vault, secrets);
  }
  const qualified = qualifyConnection(vault, vaultName, validated);
  const localVaults = new Map([[vaultName, vault]]);
  for (const ref of connectionSecretRefs(qualified, vaultName)) {
    if (ref.vault === vaultName && resolveValue(localVaults, ref) === undefined) {
      throw new BlindDropError("SECRET_NOT_FOUND");
    }
  }
  if (secrets !== undefined) saveVault(vaultPath, vault, passphrase);
  connections[name] = qualified;
  writeConnections(context.path, connections);
}
