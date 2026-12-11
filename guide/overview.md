# Overview

BlindDrop is a local vault and desktop app that lets coding agents use your API keys without ever seeing them.

Think of a password manager's autofill, built for API requests. You store your credentials in encrypted vault files on your computer and create **connections** for the services an agent may call. When an agent makes a request through BlindDrop, BlindDrop attaches the real credential, sends the request to the service, checks the response so the key is not echoed back, and returns the result.

No BlindDrop account, cloud service, subscription, background daemon, or provider integration is required. Services receive their ordinary authentication over HTTPS.

## How it works

```text
You (BlindDrop app)  ── unlock vault ──▶  BlindDrop local runtime
                                               ▲            │
Encrypted vault file ──────────────────────────┘            │ adds real key over HTTPS
                                                            ▼
Agent (MCP or SDK)   ── named connection ──▶  BlindDrop ──▶ Provider API
                     ◀── checked response ──            ◀── response
```

1. **Secrets stay in encrypted vaults.** Each vault is a local file encrypted with scrypt and AES-256-GCM under a passphrase only you know. You can keep separate vaults for separate contexts (for example, `personal` and `work`) and unlock only the vault a task needs.
2. **Connections map a service to its credentials.** A connection defines one fixed HTTPS origin (such as `https://api.github.com`), how that service authenticates (Bearer token, header, query parameter, Basic auth, OAuth refresh grant, JWT bearer exchange, AWS SigV4, mutual TLS, or a fixed Modal Function), and which vault fields supply the credentials.
3. **Agents hold a tool, never the key.** Through BlindDrop's MCP server (`blinddrop agent`), an agent sees four tools: `list_connections`, `execute_http`, `invoke_modal_function`, and `request_connection`. None of them can read a secret or write a connection; `request_connection` only opens the prefilled new-connection form for a named template in your BlindDrop window so you can paste the key and save. CLI `blinddrop serve` has no owner window and exposes only the first three tools.
4. **Programs and SDKs use a local endpoint.** When a task needs an SDK or command-line script instead of single MCP calls, `blinddrop run --app` gives that process a temporary local URL and session token, never the real key.
5. **Responses are checked before release.** BlindDrop decodes compressed responses (gzip, deflate, Brotli), drops `Set-Cookie` headers, and blocks responses that echo the credential or session token back (`RESPONSE_BLOCKED`).

## What BlindDrop protects against

- **Keys in prompts, transcripts, and generated code.** Agents never receive a stored credential value, so they cannot accidentally print, log, or commit it.
- **Credential sprawl across `.env` files.** Keys stay encrypted in your local vaults instead of sitting in plaintext copies across project folders.
- **Redirected or cross-origin exfiltration.** Each connection is locked to one exact HTTPS origin. BlindDrop refuses absolute URLs, other hosts, redirects (MCP returns them without following; the SDK endpoint rejects them), and private or cloud-metadata IP addresses unless you explicitly allow a private destination.
- **Reflected credentials.** If an API echoes a credential back in headers or body (including across streamed chunks), BlindDrop withholds or truncates the response.
- **Stale access after you finish.** Locking a vault immediately removes its connections from agent access. Locking all vaults or quitting BlindDrop ends access and replaces the session token.

## What BlindDrop does not protect against

BlindDrop is a local vault and broker, not a sandbox or container. Be clear about where its boundary ends:

- **Agent host and OS permissions.** Your agent harness and operating system are responsible for preventing an agent from reading or editing BlindDrop's files (`~/.config/blinddrop/`), capturing your unlock input, or inspecting the app's process memory. Connection definitions in `~/.config/blinddrop/connections.json` are plaintext owner-only files (mode `0600`) that store destinations and references — not secret values — so an agent with unrestricted write access to that folder could alter where a key is sent. An unrestricted agent running without host permission checks is outside BlindDrop's assumed boundary.
- **Misuse of what a key permits.** If a stored key can delete a database or charge a card, an agent authorized to use that connection can still make that API call. Use least-privilege or read-only keys at the provider whenever possible.
- **A malicious API disguising a key.** Response checking looks for the literal credential and forms built from it. A hostile server that encodes or transforms the key before echoing it back can bypass literal checks. In streaming SDK responses, bytes already sent before a later chunk triggers a block cannot be recalled.
- **Fixed-endpoint CLIs and non-HTTP protocols.** BlindDrop does not install a MITM root certificate or intercept arbitrary TLS traffic. Programs work with `run` only if they let you configure a base URL and send a Bearer or `x-api-key` header. Native database protocols, SSH, WebSocket, browser login automation, and general gRPC are not supported (the one exception is invoking a single owner-selected Modal Function through Modal's official SDK).
- **Programs that start BlindDrop.** A program on your account can start BlindDrop with an environment it chose. BlindDrop accepts no debugger options, ignores certificate-authority overrides, and does not start with a command-line switch it does not use or with `NODE_DEBUG`, `NODE_COMPILE_CACHE` or `ELECTRON_ENABLE_LOGGING` set, but that refusal does not stop a program that has prepared a Node.js compile cache folder in advance, and on Linux a program can load its own code into a BlindDrop it starts (`LD_PRELOAD`) or attach a debugger to it. On the Mac, the signed 0.7.0 can be given the Keychain item that seals **Touch ID** and **Without asking** passphrases and still accepts a debugger, so a program that starts 0.7.0 that way could reach them (reasoned, not tried); keep a vault that must not be reachable on **Passphrase**.
- **Guard hooks are guidance, not enforcement.** The plugin's guard hook steers agents away from `~/.config/blinddrop/`, but it only sees tool calls the host sends to hooks and does not replace OS or harness permissions.

See `SECURITY.md` in the repository for the security policy and how to report vulnerabilities privately.

## Next steps

- Ready to try it? Follow [Install](install.md) and [Quick start](quick-start.md).
- Want to see which services have ready-made setups? See [Adding services](services.md).
