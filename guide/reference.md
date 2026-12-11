# Reference

Technical reference for BlindDrop's MCP tools, error codes, CLI commands, settings, keyboard shortcuts, and limits.

## MCP tools

`blinddrop agent` exposes four tools. None of them can read stored secret values or write vault or connection data; `request_connection` only opens the owner's prefilled new-connection form for a named template. CLI `blinddrop serve` has no owner page and exposes only the first three tools.

### `list_connections`

Takes no arguments (`{}`). Returns `{ "connections": [...] }`.

With **BlindDrop.app** or `blinddrop ui`, if at least one vault is unlocked, `list_connections` returns every enabled connection that is usable or locked (connections whose vault is unregistered/missing or whose secret cannot resolve are omitted). If every registered vault is locked, `list_connections` raises the unlock prompt and returns `VAULT_LOCKED` if not unlocked within 20 seconds. If no vault is registered yet, it returns an empty list.

Each item contains:

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Connection name to pass to `execute_http` or `invoke_modal_function` |
| `origin` | string | Fixed HTTPS origin |
| `authType` | string | Authentication type (`bearer`, `header`, `query`, `basic`, `bindings`, `oauth2`, `jwt-bearer`, `aws-sigv4`, `modal`, `none`) |
| `recipe` | string \| null | Bundled template ID, or `null` for generic guidance |
| `tool` | `"execute_http"` \| `"invoke_modal_function"` | Tool to call for this connection |
| `summary` | string | One-line description of what the connection is for |
| `example` | object | Complete example input for `tool`, already naming this connection |
| `schematic` | boolean | `true` when `example` contains placeholders (such as `<bucket>`) or is not a concrete provider call |
| `notes` | string[] | Usage notes (required headers, permissions, destructive-action warnings) |
| `target` | object *(Modal only)* | Fixed `{ app, function, environment, usage? }` |
| `available` | boolean | `true` if usable now; `false` if a required vault is locked |
| `reason` | `"locked"` *(when unavailable)* | Present when `available` is `false` |

`list_connections` never reads a vault and never emits secret values, field labels, stored notes, vault names, secret references, client IDs, or token IDs.

### `execute_http`

Performs one HTTPS request through an authorized non-Modal connection.

**Input:**

| Field | Type | Required | Notes |
|---|---|---|---|
| `connection` | string | Yes | Connection name from `list_connections` |
| `path` | string | Yes | Request path on the connection's fixed origin (no absolute URLs) |
| `method` | string | No | `GET` (default), `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` |
| `query` | `Record<string, string>` | No | Query parameters |
| `headers` | `Record<string, string>` | No | Extra request headers (routing/hop-by-hop headers are forbidden; configured auth headers override caller headers) |
| `body` | string | No* | UTF-8 request body |
| `bodyBase64` | string | No* | Strict base64-encoded binary body |
| `multipart` | `{ fields?, files: [...] }` | No* | Multipart form upload (`files` entries: `{ name, filename, contentType?, dataBase64 }`) |
| `responseEncoding` | `"utf8"` \| `"base64"` | No | Default `"utf8"`; use `"base64"` for binary responses |

*\*Provide at most one of `body`, `bodyBase64`, or `multipart`.*

**Output:** `{ "status": number, "headers": Record<string, string>, "body": string }` (plus `"bodyEncoding": "base64"` when `responseEncoding` is `"base64"`).

### `invoke_modal_function`

Invokes the single owner-selected deployed Modal Function of a Modal connection.

**Input:**

| Field | Type | Required | Notes |
|---|---|---|---|
| `connection` | string | Yes | Modal connection name from `list_connections` |
| `args` | JSON array | No | Positional arguments (default `[]`) |
| `kwargs` | JSON object | No | Keyword arguments (default `{}`) |

**Output:** `{ "result": <JSON value> }`.

### `request_connection`

Asks the owner to add a connection for a service `list_connections` does not show. Listed by `blinddrop agent` and the app's endpoint only (not listed by CLI `blinddrop serve`).

**Input:**

| Field | Type | Required | Notes |
|---|---|---|---|
| `template` | string | Yes | Bundled template ID (enumerated in the tool's input schema) or `"custom"` — never an origin, header, or credential value |
| `reason` | string | Yes | Plain-text reason shown to the owner (`1`–`300` characters) |

**Output:** `{ "message": string }` returned immediately without reporting whether the owner adds the connection. BlindDrop comes forward as for an unlock and opens **New connection** with that template once the workspace is showing and free (otherwise the workspace shows the request with **Add…** and **Dismiss**, or the Unlock or Welcome screen shows one line for it with **Dismiss**). A second request for the same template while one waits changes nothing (for `custom`, only one with the same reason); at most 50 requests wait. Requests have no time limit, survive a lock, and clear when **Agent access** turns off or BlindDrop quits.

## Error codes

All broker errors return static `error.code` and `error.message` fields (with MCP `isError: true` or the HTTP status below on the local HTTP endpoint):

| Code | HTTP | Meaning |
|---|---|---|
| `INVALID_INPUT` | 400 | Request, option, JSON definition, or name failed validation |
| `UNSUPPORTED_OPERATION` | 400 | Connection does not support the called tool (for example, `execute_http` on a Modal connection) |
| `UNLOCK_FAILED` | 401 | Wrong passphrase or damaged vault archive |
| `ACCESS_DENIED` | 403 | Session token invalid/replaced, or operation not authorized |
| `DESTINATION_DENIED` | 403 | Target host, redirect (SDK), private/metadata IP, or Modal server URL refused |
| `VAULT_NOT_FOUND` | 404 | Vault file does not exist (or every registered vault file is missing) |
| `SECRET_NOT_FOUND` | 404 | Referenced secret or field does not exist or is disabled |
| `CONNECTION_NOT_FOUND` | 404 | Connection does not exist or is disabled |
| `VAULT_EXISTS` | 409 | Target vault, backup path, or existing setup already exists |
| `PORT_UNAVAILABLE` | 409 | A local port could not be bound: a fixed OAuth callback or `ui --port` port is in use, or no free session port was found |
| `SESSION_EXPIRED` | 410 | Session lifetime elapsed |
| `SESSION_CLOSED` | 410 | Session closed or request cancelled |
| `REQUEST_TOO_LARGE` | 413 | Request exceeded size limit |
| `VAULT_LOCKED` | 423 | A vault required by the call is locked; unlock was requested and nothing was sent upstream |
| `BUSY` | 429 | Concurrent request cap reached (4 single-user; on a team host, 4 per member and 32 host total), or setup backup is in progress |
| `STORAGE_ERROR` | 500 | Local file read/write failed |
| `INPUT_UNAVAILABLE` | 500 | No terminal or inherited descriptor available for owner input |
| `VAULT_INVALID` | 502 | Vault file or backup folder is damaged or unsupported |
| `SECRET_INVALID` | 502 | Stored credential contains characters that cannot be sent (for example, invalid HTTP header characters); nothing was sent |
| `SIGN_IN_REFUSED` | 502 | Provider rejected OAuth or JWT sign-in; nothing was sent to the API — sign in again or update the connection |
| `RESPONSE_BLOCKED` | 502 | Upstream response contained credential or session-token material and was withheld |
| `RESPONSE_TOO_LARGE` | 502 | Upstream response exceeded size limit (before or after decompression) |
| `UNSUPPORTED_RESPONSE` | 502 | Unsupported content encoding, invalid UTF-8 in default mode, non-JSON Modal result, or OAuth token response without a refresh token |
| `UPSTREAM_ERROR` | 502 | Upstream transport or server failure; outcome may be unknown |
| `INTERNAL_ERROR` | 502 | Unexpected internal failure |
| `HOST_UNREACHABLE` | 503 | A member's BlindDrop could not reach its team host (no answer from the host's own listener through the HTTPS address or SSH forward); the request was not sent |
| `TIMEOUT` | 504 | Request exceeded its timeout; upstream outcome may be unknown |

## CLI commands

Global options (placed **before** the subcommand):

- `--vault <path>` — encrypted vault archive path (default `~/.config/blinddrop/vault.enc`)
- `--password-fd <fd>` — read the vault passphrase from an inherited file descriptor (UTF-8 to EOF, one trailing newline stripped; closes after read)
- `-V, --version` — print version
- `-h, --help` — print help

| Command | Description and options |
|---|---|
| `blinddrop init` | Create a new encrypted vault |
| `blinddrop passwd [--new-password-fd <fd>]` | Re-encrypt the vault with a new passphrase |
| `blinddrop secret set <name> [--secret-fd <fd>]` | Add or replace a single-value secret (stored in its `value` field) |
| `blinddrop secret disable <name>` | Disable a secret for newly started sessions |
| `blinddrop secret remove <name>` | Remove an unreferenced secret |
| `blinddrop connection set <name> --origin <url> --auth <type> [...]` | Add or replace a connection. `--auth`: `bearer`, `basic`, `header`, or `query`. Options: `--secret <ref>`, `--username-secret <ref>`, `--password-secret <ref>`, `--field <name>`, `--allow-private` |
| `blinddrop connection import <name> <file>` | Add or replace a connection from a JSON definition file (max 64 KiB) |
| `blinddrop connection disable <name>` | Disable a connection for newly started sessions |
| `blinddrop oauth login <name> <file> [--no-browser]` | Run browser OAuth PKCE consent and save refresh grant + connection |
| `blinddrop list` | Print owner-visible secret and connection metadata as JSON (never secret values) |
| `blinddrop serve --allow <name> [--http] [--port <port>] [--ttl <sec>] [--session-file <path>]` | Serve one finite MCP session (stdio by default, or Streamable HTTP + SDK with `--http`). Repeat `--allow` for multiple connections. `--ttl`: `1`–`86400` (default `3600`) |
| `blinddrop ui [--port <port>] [--no-browser]` | Start the owner web UI and local agent endpoint on loopback (`--port` default `0`) |
| `blinddrop agent [--team]` | Stdio MCP server that forwards tool calls to the running app or `blinddrop ui`; with `--team`, to the joined team host (see [BlindDrop Team](team.md)) |
| `blinddrop team join [--ssh-key <file>]` | Join a team host with the invite read at a hidden prompt or from standard input, never from an argument. `--ssh-key` names a CI job's SSH key on the SSH route |
| `blinddrop run [--app] [--team] [--base-url-env <name>] [--api-key-env <name>] [--port <port>] [--ttl <sec>] <connection> -- <command> [args...]` | Run a command with `BLINDDROP_BASE_URL` and `BLINDDROP_TOKEN`. With `--app`, uses the running app without prompting (`--port` and `--ttl` not allowed). With `--app --team`, uses the joined team host: the command gets a token for that one connection, valid only while it runs, never the member's pass |

## Settings fields

Stored in `~/.config/blinddrop/settings.json` (mode `0600`):

| Field | Type and default | Effect |
|---|---|---|
| `appearance` | `"system"` \| `"light"` \| `"dark"` (default `"system"`) | Page and native Mac appearance |
| `sessionPort` | integer `1`–`65535` (random `49152`–`65535` on first use) | Preferred loopback port for app and CLI HTTP sessions; advances if occupied |
| `sessionFile` | boolean (default `true`) | **Agent access:** publish `session.json` while the app or `ui` runs |
| `lockOnSleep` | boolean (default `true`) | *Desktop app:* default lock on sleep |
| `lockOnScreenLock` | boolean (default `false`) | *Desktop app (macOS and Windows):* default lock on screen lock |
| `idleLockMinutes` | `0`, `1`, `5`, `15`, `30`, or `60` (default `0` / Off) | *Desktop app:* default system-idle lock timeout |
| `vaultLockPolicies` | map of vault name → `{ lockOnSleep, lockOnScreenLock, idleLockMinutes }` (default `{}`) | *Desktop app:* per-vault automatic locking overrides (max 256 entries; `lockOnScreenLock` applies on macOS and Windows) |
| `openAtLogin` | boolean (default `false`) | *Desktop app:* start BlindDrop at login |
| `showDockIcon` | boolean (default `true`) | *macOS only:* show Dock icon (hiding it switches to menu-bar-only mode and hides the macOS app menu bar; use the Settings gear button, `⌘,`, or right-click the menu-bar icon) |
| `lastVault` | path \| `null` | Vault selected on the next Unlock screen |
| `recentVaults` | string[] (max 10, newest first) | Recent vaults list on the Welcome screen |
| `lastBackupAt` | ISO timestamp \| `null` | Timestamp shown under **Last vault export** |
| `ui` | object (max 4 KiB) | Owner page view state |

In signed macOS builds, **Settings → General → Update automatically** (default on) is stored separately in Electron's `userData/updater.json` (mode `0600`), outside `settings.json`.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `⌘N` | New connection |
| `⇧⌘N` | New secret |
| `⌘E` | Edit selected connection |
| `⌘R` | Edit secret of selected connection |
| `⇧⌘C` | Copy selected connection name |
| `⌘F` | Focus search |
| `⌘1` / `⌘2` | Switch between List and Table views |
| `⌃⌘S` | Show or hide sidebar |
| `⌘O` | Open vault |
| `⌘L` | Lock all vaults |
| `⌘,` | Open Settings |
| `⌘/` | Show keyboard shortcuts |
| `⌘W` | Close window (keeps app running in menu bar) |
| `⌘Q` | Quit BlindDrop (locks vaults and stops agent access) |

## Limits

### Requests and responses

| Limit | MCP (`execute_http` & `invoke_modal_function`) | SDK HTTP endpoint (`run` / `run --app`) |
|---|---|---|
| Request size | 1 MiB (MCP message max 2 MiB) | 16 MiB |
| Response size (compressed and decompressed) | 4 MiB | 64 MiB |
| Headers size | 16 KiB | 16 KiB |
| Timeout per operation | 30 seconds | 10 minutes |
| Concurrent operations | 4 (team host: 4 per member, 32 host total) | 4 (team host: 4 per member, 32 host total) |
| Redirects | Returned to caller without following | Rejected (`DESTINATION_DENIED`) |
| Content encodings decoded | identity, gzip, deflate, Brotli | identity, gzip, deflate, Brotli |
| Cookies and trailers | Stripped | Stripped |

### Agent MCP (`blinddrop agent`) timing

- App auto-launch wait: up to **8 seconds**
- Locked-vault retry wait: retries every **1 second** for up to **20 seconds**
- Maximum single call duration: about **58 seconds** (8 s launch + 20 s unlock wait + 30 s request timeout)
- App session token renewal: every **24 hours** (renewed 60 seconds before expiry)

### Vault and configuration limits

- Vault archive maximum size: **16 MiB**
- Single secret value or passphrase maximum size: **64 KiB**
- Registered vaults maximum: **256**
- Compound `bindings` per connection maximum: **16**
- Connection definition JSON file maximum: **64 KiB**
- Groups maximum: **64** total, **16** per connection
- Modal `usage` description maximum: **2,048 bytes**
- `request_connection` `reason` maximum: **300 characters**
- OAuth `scope` maximum: **8,192 bytes**; `audience` / `resource` maximum: **2,048 bytes**; browser consent timeout: **5 minutes**
- Activity log view tail: reads up to the last **4 MiB** (up to **2,000** events per query)
