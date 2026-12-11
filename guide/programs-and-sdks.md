# Programs and SDKs

Single API calls belong in `execute_http`. When you or an agent need to run an existing script, CLI client, or official SDK (including streaming responses), wrap the command with `blinddrop run`.

BlindDrop gives the child process a local base URL and a temporary session token — never the stored API key. When the child sends an HTTP request to that local URL, BlindDrop strips the session token, attaches the real credential over HTTPS, checks the response, and streams the result back.

## Agent-run commands (`run --app`)

When an agent needs to run a script or SDK against the running BlindDrop app, it uses `run --app`:

```sh
blinddrop run --app CONNECTION -- COMMAND ARGS...
```

Map the variables your SDK expects with `--base-url-env` and `--api-key-env`:

```sh
blinddrop run --app anthropic \
  --base-url-env ANTHROPIC_BASE_URL \
  --api-key-env ANTHROPIC_API_KEY \
  -- node script.mjs
```

How `run --app` behaves:

- **No passphrase prompt.** It reads `~/.config/blinddrop/session.json` from the running app. When run via the app's bundled runtime (which BlindDrop's skill and MCP instructions give agents automatically, so no CLI on `PATH` is required), it launches **BlindDrop.app** in the background if the app is not running.
- **Environment variables passed to the child:** `BLINDDROP_BASE_URL` (the local URL ending in `/api/CONNECTION/`) and `BLINDDROP_TOKEN` (the app's current session token), plus any `--base-url-env` / `--api-key-env` aliases you requested, beside the environment `run --app` was started with, except `NODE_OPTIONS` and `NODE_EXTRA_CA_CERTS`: from 0.7.1 the app's bundled runtime drops both. A Node.js program that needs them gets them on its own command line, for example `run --app CONNECTION -- env NODE_EXTRA_CA_CERTS=/path/to/ca.pem node script.mjs`.
- **Locked connection:** If a vault the connection needs is locked, the child's first HTTP request gets **HTTP 423** (`VAULT_LOCKED`) and BlindDrop raises its unlock prompt. Run the command again once unlocked.
- **Session token lifetime:** The token works for connections usable in the app's current session and stops working as soon as every vault locks, **Agent access** is turned off, the session port changes in Settings, or the 24-hour renewal occurs.
- **Options not allowed with `--app`:** `--port` and `--ttl` cannot be passed with `--app` because the running app owns its port and session lifetime.
- **Not for Modal Functions:** Modal Function connections work only through `invoke_modal_function`.
- **Not on Windows yet:** on Windows, BlindDrop does not give agents a `run --app` command, and running programs through BlindDrop is not available.

> [!NOTE]
> If Claude Code installed BlindDrop from a plugin directory rather than from **Settings → Sessions**, the skill uses the plugin launcher automatically:
> `sh "${CLAUDE_PLUGIN_ROOT}/scripts/blinddrop.sh" run --app CONNECTION -- COMMAND`

### Sandboxed shells

Agent hosts that sandbox shell commands can block `run --app`:

- In **Claude Code's** sandboxed Bash, child processes cannot reach local loopback servers by default, and a `Read(~/.config/blinddrop/**)` deny rule prevents reading `session.json`.
- In **Codex's** default sandbox, loopback network access is blocked.

To let an agent use `run --app` in those hosts, allow the command to run outside the shell sandbox using the host's own permission settings.

## Owner-terminal commands (`run`)

Without `--app`, `blinddrop run` is for running a command yourself in your own terminal using the optional CLI:

```sh
blinddrop run CONNECTION -- COMMAND ARGS...
```

BlindDrop asks for your vault passphrase at a hidden prompt, starts a scoped local HTTP session for that one connection, runs the command, and shuts down the session as soon as the command exits (or when Ctrl-C or `--ttl` expires, terminating the child process).

Options:

- `--base-url-env NAME` — also set `NAME` to the connection's local base URL.
- `--api-key-env NAME` — also set `NAME` to the session token.
- `--port PORT` — bind a specific loopback port (saves as your preferred port unless `--port 0`, which picks a temporary port).
- `--ttl SECONDS` — session lifetime from `1` to `86400` (default `3600`).

## Runnable examples

The CLI package ships two ready-to-run examples under `examples/` (with the user-local CLI install, `~/.local/lib/node_modules/blinddrop/examples/`).

### Ordinary HTTP client

`examples/request.mjs` reads `BLINDDROP_BASE_URL` and `BLINDDROP_TOKEN` and uses Node's built-in `fetch`:

```sh
# GitHub REST API (requires a "github" connection)
blinddrop run github -- node examples/request.mjs /user

# Fly.io Machines API (requires a "fly" connection with a complete "FlyV1 ..." value)
blinddrop run fly -- node examples/request.mjs '/v1/apps?org_slug=personal'

# Google Drive API (requires a "google-drive" OAuth connection)
blinddrop run google-drive -- node examples/request.mjs \
  '/drive/v3/files?pageSize=10&fields=files(id,name)'
```

> [!TIP]
> When writing your own HTTP client, append relative paths onto `BLINDDROP_BASE_URL` so you keep its `/api/CONNECTION/` prefix (for example, `base + path.slice(1)`). Calling `new URL("/v1/items", base)` with a leading slash discards the `/api/CONNECTION/` prefix and fails.

### Official Anthropic SDK with streaming

`examples/anthropic.mjs` has zero BlindDrop imports and disables automatic retries so ambiguous failures are never silently replayed. In your own application directory, install `@anthropic-ai/sdk`, copy the example in from the CLI package, and run it:

```sh
npm install @anthropic-ai/sdk@0.125.0
cp "$HOME/.local/lib/node_modules/blinddrop/examples/anthropic.mjs" .
blinddrop run anthropic \
  --base-url-env ANTHROPIC_BASE_URL \
  --api-key-env ANTHROPIC_API_KEY \
  -- node anthropic.mjs YOUR_AVAILABLE_MODEL 'Say hello in one sentence.'
```

The example must sit in the directory where the SDK is installed, because Node resolves `@anthropic-ai/sdk` from the script's own folder, not from the folder you run it in.

Inside the child process, `ANTHROPIC_API_KEY` holds only the temporary session token and `ANTHROPIC_BASE_URL` points to BlindDrop's local endpoint. Streamed text deltas arrive in real time while BlindDrop checks each chunk across chunk boundaries.

## What fits, and what does not

**Works with `run` / `run --app`:**

- Any HTTP client or SDK that lets you override its base URL and send the session token in **either** `Authorization: Bearer TOKEN` **or** `x-api-key: TOKEN` (send one, not both).
- Ordinary HTTP requests (up to **16 MiB** request body) and streamed HTTP / Server-Sent Events responses (up to **64 MiB** before and after gzip/deflate/Brotli decompression, up to **10 minutes** total, up to **4** concurrent requests).

**Does not work with `run` / `run --app`:**

- Command-line tools with hard-coded API hostnames (such as `gh`) or tools that refuse custom base URLs — BlindDrop does not install a MITM certificate or intercept TLS traffic.
- Redirects: the SDK endpoint rejects HTTP `3xx` redirects (`DESTINATION_DENIED`) so a client cannot be steered off its configured origin.
- Native database drivers, SSH, WebSocket, and general gRPC.

**Streaming redaction note:** BlindDrop withholds a sliding tail window to catch credentials split across chunks before forwarding bytes. If a later chunk echoes a credential, BlindDrop truncates the stream immediately, though bytes already delivered earlier in the stream cannot be recalled. Cookies and trailers are always stripped.
