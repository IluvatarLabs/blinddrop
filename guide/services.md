# Adding services

In BlindDrop, **secrets** and **connections** are separate:

- A **secret** holds one or more encrypted credential fields inside a vault (for example, an API key, or an AWS access key ID paired with its secret access key).
- A **connection** holds the non-secret routing and authentication settings — the service's exact HTTPS origin, authentication method, and references to the vault fields it uses (`vault#secret#field`).

Because connections reference vault fields, one credential bundle can be reused across connections without storing the key twice, and a connection is usable by agents only while every vault holding its secrets is unlocked.

## Add a service from a template

Click **New connection** (`⌘N`) to open the template picker (46 provider templates plus **Custom**, plus a hidden **Modal web endpoint** option inside Modal). Type in the **Filter services** box to narrow by name, template ID, credential type, origin, or environment variable name; use the arrow keys and Return to pick without the mouse, and **Custom** stays reachable at the bottom even when no template matches.

Each template prefills the provider's HTTPS origin, authentication mechanism, and credential fields so you only enter what is specific to your account. When a template includes a documented key-creation page, **New connection** and **New secret** show a **Get a key** link that opens that page in your default browser.

Templates are static configuration bundled with BlindDrop — they use BlindDrop's generic authentication mechanisms (plus Modal's official SDK for Modal Functions) rather than downloading a remote catalogue.

### Popular templates

| Service | What you enter | Notes |
|---|---|---|
| **Fly.io** | Complete `FlyV1 ` Authorization value | Paste the whole value starting with `FlyV1 `, not just the token body. |
| **Anthropic** | API key | Sent in `x-api-key`. Agents send `anthropic-version` per request. |
| **GitHub (personal access token)** | Fine-grained or classic PAT | Sent as Bearer token to `https://api.github.com`. |
| **GitHub (OAuth app)** | Client ID + Client secret, then sign in | Uses **Save and connect**; see [OAuth sign-ins](oauth.md#github-oauth-app). |
| **Stripe** | Secret (`sk_`) or restricted (`rk_`) key | Sent as Basic username with an empty password. Publishable key and backup code are optional stored metadata. |
| **AWS (SigV4)** | Access key ID + Secret access key (+ optional session token) | Defaults to STS in `us-east-1`; edit origin, region, and signing service for other AWS APIs. |
| **AWS KMS** | Region + AWS access key pair | Builds `https://kms.<region>.amazonaws.com` with signing service `kms`. |
| **AWS SES** | Region + AWS access key pair | Builds `https://email.<region>.amazonaws.com` with signing service `ses`. |
| **Google APIs** | OAuth client ID + secret, API origin, scopes, then sign in | Any `https://<api>.googleapis.com` origin keeps its guidance; see [OAuth sign-ins](oauth.md#google-apis). |

### More templates

| Service | What you enter | Notes |
|---|---|---|
| **OpenAI** | API key | Sent as Bearer token to `https://api.openai.com`. |
| **Postmark** | Server token | Sent in `X-Postmark-Server-Token`. Account-level endpoints need a separate connection using `X-Postmark-Account-Token`. |
| **Twilio** | API key SID + API key secret | Do not use your Account SID as the username: Twilio echoes the Account SID in every response, causing `RESPONSE_BLOCKED`. |
| **Dropbox** | App key (+ optional App secret), fixed callback port, then sign in | Uses **Save and connect**; uploads/downloads on `content.dropboxapi.com` need a separate connection. |
| **Cloudflare R2** | Account ID + R2 S3 access key pair | Builds `https://<account>.r2.cloudflarestorage.com` with region `auto` and service `s3`. |
| **DigitalOcean Spaces** | Region + Spaces access key pair | Builds `https://<region>.digitaloceanspaces.com` with service `s3`. |
| **Telegram Bot** | Bot token from BotFather | Prepends `/bot<token>` to the request path automatically. File downloads (`/file/bot<token>/`) need a separate connection. |
| **Backblaze B2 (S3)** | Bucket region + application key pair | Uses the S3-compatible endpoint (`https://s3.<region>.backblazeb2.com`) with SigV4 rather than the native B2 API. |
| **Tigris** | Bucket name + access key pair | Builds virtual-hosted `https://<bucket>.t3.storage.dev`; one connection serves one bucket. |
| **Together AI** | API key | Sent as Bearer token to `https://api.together.ai`. |
| **Makora** | API key | Sent as Bearer token to `https://generate.makora.com`. |
| **Modal** | Account token ID + secret, plus deployed app, Function, and environment | Invoked with `invoke_modal_function`. Also offers a **Modal web endpoint** option inside the sheet for HTTPS endpoints using `Modal-Key` / `Modal-Secret` Proxy Tokens. |
| **AgentMail** | API key | Display name and key prefix are optional stored metadata. |
| **Vast.ai** | API key | Sent as Bearer token to `https://console.vast.ai`. |
| **Lambda Cloud** | API key | Name and recovery code are optional stored metadata. |
| **Cloudflare API** | User API token (**My Profile → API Tokens**) | Sent as Bearer token to `https://api.cloudflare.com`. **Test** checks user tokens only, not account API tokens. |
| **Slack** | Bot or user token | Sent as Bearer token to `https://slack.com`. Marked schematic (no **Test** button) because Slack's Web API returns HTTP 200 even for invalid tokens. |
| **Notion** | Integration token | Sent as Bearer token to `https://api.notion.com`. Agents send `Notion-Version` per request. |
| **GitLab** | Personal access token | Sent in `PRIVATE-TOKEN` to `https://gitlab.com`. |
| **Vercel** | Access token | Sent as Bearer token to `https://api.vercel.com`. **Test** reads your user profile, which a project-scoped token cannot do; that token still works for calls to its own project. |
| **Google Gemini** | API key | Sent in `x-goog-api-key` to `https://generativelanguage.googleapis.com`. |
| **Mistral** | API key | Sent as Bearer token to `https://api.mistral.ai`. |
| **xAI** | API key | Sent as Bearer token to `https://api.x.ai`. |
| **Groq** | API key | Sent as Bearer token to `https://api.groq.com`. |
| **OpenRouter** | API key | Sent as Bearer token to `https://openrouter.ai`. |
| **DeepSeek** | API key | Sent as Bearer token to `https://api.deepseek.com`. |
| **Fireworks AI** | API key | Sent as Bearer token to `https://api.fireworks.ai`. |
| **Cohere** | API key | Sent as Bearer token to `https://api.cohere.com`. |
| **Perplexity** | API key | Sent as Bearer token to `https://api.perplexity.ai`. |
| **Resend** | API key | Sent as Bearer token to `https://api.resend.com`. |
| **SendGrid** | API key | Defaults to `https://api.sendgrid.com`; edit Origin to `https://api.eu.sendgrid.com` for EU subusers while keeping template guidance. |
| **Linear** | API key | Sent in `Authorization` (without `Bearer`) to `https://api.linear.app`. |
| **Discord (bot)** | Bot token | Sent in `Authorization: Bot <token>` to `https://discord.com`. |
| **Sentry** | Personal token with the `org:read` scope | **Test** cannot confirm an organization token, such as the one the Sentry wizard creates. Defaults to `https://sentry.io`; edit Origin to `https://us.sentry.io` or `https://de.sentry.io` (or a self-hosted origin) while keeping guidance on `*.sentry.io`. |
| **PagerDuty** | REST API key | Sent in `Authorization: Token token=<key>` to `https://api.pagerduty.com`; edit Origin to `https://api.eu.pagerduty.com` for the EU region. |
| **Hugging Face** | Access token | Sent as Bearer token to `https://huggingface.co` (Hub API; Inference Providers on `https://router.huggingface.co` use a separate connection). |
| **DigitalOcean API** | Personal access token | Sent as Bearer token to `https://api.digitalocean.com`. |

**Custom** appears last in the picker for any other HTTPS service.

> [!NOTE]
> Templates are written from each provider's documentation; not every template has been verified against a live account. Use **Test** after saving (where available) to confirm your credential works with the provider.

## Test a connection

When you save a connection created from a template with a concrete read-only example — or update a secret that connection uses — BlindDrop automatically runs that read-only test request through the same path an agent uses and shows the provider's HTTP status and short error message (or BlindDrop's own error if the request could not be sent).

You can also click **Test** in the connection's detail pane at any time.

- Saving never depends on the test succeeding.
- A non-2xx HTTP status is the provider's answer, not necessarily a broken setup: for example, a valid least-privilege key that lacks permission for the test endpoint returns `403`.
- Test requests are logged in **Activity** just like agent calls.
- Connections without a concrete read-only example (such as **Custom**, **Modal**, **Slack**, and templates whose example needs a task-specific bucket, key ID, or Account SID) do not show a **Test** button.

## Secrets, fields, and reuse

Open the **Secrets** view to manage stored credentials directly, or click **New secret** (`⇧⌘N`).

- **Typed multi-field secrets:** Built-in types are `api-key`, `login`, `keypair`, `aws`, `tls`, `oauth`, `jwt`, and `custom`, plus every template's provider bundle. You can edit labels, add custom fields, or mark a field as masked or multiline (for PEM blocks).
- **Field roles:** In template bundles, **credential** fields are sent by authentication; **metadata** fields (such as a Stripe publishable key or Lambda recovery code) are stored for your reference and never sent; **note** fields store a copy of a configuration value and never change what the connection sends (edit the connection itself with **Edit…** to change origins, regions, or scopes).
- **Hidden values:** Stored secret values are never shown back. When editing a secret or connection, leave a credential input blank to keep its stored value. Single-line credential fields strip pasted line breaks automatically.
- **Reusing an existing secret:** In the connection sheet, choose an existing stored secret and field instead of pasting the key again. After creating a provider bundle in **New secret**, click **Create connection…** to wire it up right away.

### Reference syntax

Connections point to fields using `vault#secret#field`:

- `work#aws-prod#aws_secret_access_key` — explicit vault, secret, and field.
- `my-key#token` — resolves in the `default` vault.
- `my-key` — resolves in the `default` vault to the `value` field (what `blinddrop secret set` creates) or the sole field of a single-field secret.

Local names for vaults, secrets, connections, and groups are case-sensitive ASCII identifiers up to 64 characters starting and ending with a letter or digit, with letters, digits, `.`, `_`, or `-` inside (`constructor` and `prototype` are reserved). Field IDs use lowercase snake_case (`^[a-z][a-z0-9_]{0,63}$`).

## Import a `.env` file

To bring existing keys out of a plaintext `.env` file and into an encrypted vault:

1. Open **Secrets**, select the target vault in the vault dropdown, and click **Import .env…** (or choose **File → Import .env file…**).
2. Choose or paste the `.env` file. BlindDrop parses standard Node dotenv syntax, including unquoted inline comments, quoted `#` characters, and quoted multiline values.
3. **Ready connections:** When variable names match every required credential of a self-contained template (case-exact against standard names such as `OPENAI_API_KEY` or `STRIPE_SECRET_KEY`; key values are never inspected), BlindDrop offers ready connections alongside any remaining variables. Each ticked connection is checked for collisions before anything is written (colliding names start unticked so existing connections and secrets are never silently overwritten), and unticking a connection lets its variable import as an ordinary secret or be skipped.
4. Review the remaining variables, adjust names if needed, and uncheck anything you do not want to import. Partial matches and templates that need extra settings (such as a region, bucket, or OAuth sign-in) stay ordinary secrets.
5. Click **Import**. One confirmation writes each ticked connection with its template's shaped typed secret (never storing the same key twice), writes any remaining ticked secrets, and runs the after-save **Test** on each testable connection. In the Mac app, a `.env` file you chose (rather than pasted text) is moved to the Trash only after the whole import succeeds; untick **Move the file to the Trash when done**, which is on by default, to keep it.

## Organize with groups

Groups are owner-side labels for connections (such as `production`, `read-only`, or a project name). They are stored in `~/.config/blinddrop/groups.json`, are not stored inside encrypted vault files, and are never visible to agents.

- Assign groups when creating or editing a connection, or right-click a connection → **Add to group…**.
- Rename or remove a group from its header in the connection list. Removing a group keeps all of its connections and secrets.
- Limits: up to 64 groups total, and up to 16 groups per connection.

## Custom connections and JSON definitions

Choose **Custom** in the template picker — or import a JSON file via **File → Import connection definition…**, **Settings → Advanced → Import a connection definition…**, or `blinddrop connection import NAME FILE` — for services that need custom placements or compound authentication.

Supported authentication types:

| Type | What it sends | Key fields |
|---|---|---|
| `bearer` | `Authorization: Bearer <secret>` | `secret` |
| `header` | Named HTTP header | `name`, `secret` |
| `query` | Named URL query parameter | `name`, `secret` |
| `basic` | HTTP Basic auth | `usernameSecret`, `passwordSecret` (omit either for empty) |
| `bindings` | Up to 16 placements across `header`, `query`, `json` (top-level), `form`, or `path` (prefix before agent path), with optional `prefix` / `suffix` | `bindings[]` (cannot mix `json` and `form`) |
| `oauth2` | Cached access token from `client_credentials` or `refresh_token` grant | `tokenEndpoint`, `grant`, `clientAuth` (`basic`, `body`, `none`), `clientId` or `clientIdSecret`, optional `clientSecret`, `refreshSecret`, `scope`, `audience`, `resource` |
| `jwt-bearer` | RS256 signed JWT assertion exchanged for a Bearer token | `tokenEndpoint`, `issuer`, `scope`, `privateKeySecret`, optional `subject`, `keyId` |
| `aws-sigv4` | AWS Signature Version 4 | `accessKeyIdSecret`, `secretAccessKeySecret`, `region`, `service`, optional `sessionTokenSecret` |
| `modal` | Modal account token pair for one fixed Function | `tokenIdSecret`, `tokenSecretSecret` + top-level `modal` object |
| `none` | No HTTP auth header (requires `tls` client certificate) | top-level `tls` object |

### Example: two credentials in a JSON body

```json
{
  "origin": "https://api.example.com",
  "allowPrivate": false,
  "enabled": true,
  "auth": {
    "type": "bindings",
    "bindings": [
      { "in": "json", "name": "client_id", "secret": "default#partner#client_id" },
      { "in": "json", "name": "client_secret", "secret": "default#partner#client_secret" }
    ]
  }
}
```

BlindDrop supplies or overrides those top-level JSON fields on every agent request.

### Mutual TLS, private CAs and private origins

- **Mutual TLS:** Add a top-level `tls` object (`certificateSecret` and `privateKeySecret` together, and optional `passphraseSecret`) to any connection definition. Store PEM values in multiline secret fields. TLS composes with any HTTP auth type (or `"auth": { "type": "none" }`).
- **Private certificate authority:** For a service whose HTTPS certificate is signed by your own or your organization's CA, turn on **Trust a private certificate authority for this service** in the connection sheet and paste the CA certificate (PEM text, one or more certificates). In a JSON definition, store it in a multiline secret field and reference it as `certificateAuthoritySecret` in the connection's `tls` object, on its own or beside the mutual TLS fields. That connection trusts the usual public roots plus your CA; no other connection trusts it, and certificate verification stays on. It covers the connection's API requests and its OAuth or JWT token requests, including the token exchange after **Save and connect**; the sign-in page itself opens in your browser, which uses your system's trust. A CA is not a credential, so `"auth": { "type": "none" }` still needs the mutual TLS fields. If the secret is missing or holds no readable certificate, requests fail instead of falling back to the public roots alone.
- **Private or localhost HTTPS endpoints:** Set `"allowPrivate": true` (or `--allow-private` on the CLI). TLS certificate verification stays enabled.

For example, an internal API on a private address, signed by your own CA:

```json
{
  "origin": "https://api.internal.example",
  "allowPrivate": true,
  "enabled": true,
  "auth": { "type": "bearer", "secret": "default#internal-api#token" },
  "tls": { "certificateAuthoritySecret": "default#internal-ca#certificate" }
}
```

From 0.7.1 the desktop app ignores Node's `NODE_EXTRA_CA_CERTS` variable, so set a private CA on the connection as above. A Modal connection has no such setting, so in the desktop app a Modal Function behind a TLS-inspecting proxy or a private CA cannot be reached. Programs an agent starts with `run --app` no longer receive `NODE_EXTRA_CA_CERTS` or `NODE_OPTIONS` from the environment; give one program its CA on its own command line: `run --app CONNECTION -- env NODE_EXTRA_CA_CERTS=/path/to/ca.pem COMMAND`. The CLI installed from the release tarball runs under your own Node.js, which still honours the variable; a connection with `certificateAuthoritySecret` uses the public roots plus its own CA instead.

## Modal Functions

A **Modal** connection lets agents invoke one specific deployed Modal Function through `invoke_modal_function` without seeing your Modal account token pair.

1. Choose **Modal** in **New connection**.
2. Enter your Modal **Token ID** and **Token secret**, then set the deployed **app**, **function**, **environment** (default `main`), and optional **usage** note (up to 2,048 bytes describing the arguments the Function expects).
3. Agents can call only that fixed target and cannot switch apps, functions, or environments.

Requirements and limits:

- The target Function must be deployed with **Modal's Python SDK 1.2 or later**. Older deployments fail before submission with `UPSTREAM_ERROR`.
- Arguments and return values must be JSON (non-JSON results fail with `UNSUPPORTED_RESPONSE`), bounded to 1 MiB input, 4 MiB output, and 30 seconds.
- BlindDrop submits one invocation (`spawn`) and never retries it; `TIMEOUT` or `UPSTREAM_ERROR` means the Function may still have run.
- Locking a required vault, **Lock All**, or **Quit** stops waiting immediately, discards any late result, and asks Modal to cancel the remote call.
- Modal Function connections use `invoke_modal_function` only — not `execute_http` and not `run --app`. For an HTTPS Modal web endpoint protected by a Proxy Token, switch to **Modal web endpoint** inside the Modal connection sheet instead.
- Note: Modal Function calls have been tested against controlled fixtures and have not yet been verified against a live deployed Modal Function.
