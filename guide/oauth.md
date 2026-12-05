# OAuth sign-ins

BlindDrop can sign in to OAuth 2.0 providers through your system browser, store the resulting refresh token inside an encrypted vault, and automatically mint fresh access tokens for agents without ever revealing the tokens.

> [!NOTE]
> **Verification status:** OAuth browser consent, refresh, rotation, and revocation handling have been verified against controlled local OAuth servers. Live sign-ins against GitHub.com, Google, and Dropbox accounts have not yet been verified end to end.

## What the provider needs

To use OAuth with BlindDrop, register an ordinary OAuth client at your provider that supports:

- Authorization code grant with **S256 PKCE**
- An HTTP loopback callback URL: `http://127.0.0.1:<port>/oauth/callback`
- Refresh token issuance (offline access)

Your browser runs on the same computer as BlindDrop. Device-code flow, OpenID Connect identity logins, OAuth discovery, custom URI schemes, and DPoP-bound grants are not supported.

## Sign in from the app

1. Click **New connection** (`⌘N`) and pick **GitHub (OAuth app)**, **Google APIs**, **Dropbox**, or **Custom** (with authentication set to **OAuth 2.0 refresh token**).
2. Enter your OAuth client ID (and client secret if required), API origin, scopes, and the vault field that will store the refresh token. You can place the refresh token in any unlocked vault.
3. Register the callback URL shown in the sheet with your OAuth provider.
4. Click **Save and connect**:
   - BlindDrop validates the form and saves any new client bundle first.
   - Your default browser opens the provider's sign-in and consent page.
   - After you approve, BlindDrop exchanges the authorization code, encrypts the refresh token into your vault, and adds the connection. Until sign-in finishes, the connection is not created.

### Behavior during sign-in

- BlindDrop runs **one sign-in at a time** with a **5-minute timeout**.
- Closing the BlindDrop window does **not** cancel an in-progress sign-in; reopening the window shows whether it is still waiting, succeeded, or failed.
- Clicking **Cancel**, denying consent, timing out, starting another sign-in, locking a required vault, **Lock All**, or **Quit** ends the attempt and rejects any late callback. Any client bundle you already saved stays saved so you can retry without re-entering it.
- If the refresh token was saved but the connection could not be saved, BlindDrop keeps the authorization and lets you click **Save again** without signing in a second time.
- If the fixed callback port you entered is already in use, sign-in fails with `PORT_UNAVAILABLE` — choose another port that matches your provider registration.
- If the provider returns an access token with **no refresh token**, sign-in fails with `UNSUPPORTED_RESPONSE` and nothing is saved. Check the provider notes below to make sure offline access / expiring user tokens are enabled.

### Re-authorizing with Sign in again…

If a provider revokes a grant or a refresh token expires, agents receive `SIGN_IN_REFUSED` without any API request being sent.

1. Open the connection in BlindDrop and click **Edit…** (`⌘E`).
2. Click **Sign in again…** next to the saved refresh token and complete browser consent.

The previous grant and connection remain in place until the new grant succeeds.

> [!TIP]
> **Shared vs. separate refresh grants:** If you create a second connection using a client bundle whose refresh field another connection already uses, BlindDrop gives the new connection its own refresh-grant secret automatically. If you intentionally share one refresh-token field across connections (for example via **Duplicate**), signing in on any of them replaces that grant for all of them with that connection's scopes — keep their scopes compatible or assign separate refresh fields.

## Provider setup notes

These steps follow each provider's documentation:

### GitHub (OAuth app)

- Add `http://127.0.0.1/oauth/callback` to your OAuth app's callback URLs (keeping any callback URLs other apps already use). GitHub accepts any loopback port, so leave the port free.
- **Client secret** is required.
- Keep the `offline_access` scope — or enable **expiring user tokens** for the OAuth app — so GitHub returns a refresh token.
- Each refresh rotates the refresh token; BlindDrop saves the new token automatically.
- GitHub Enterprise Server may not issue refresh tokens and is not covered by this template.

### Google APIs

- For a **Desktop app** OAuth client, Google accepts `http://127.0.0.1/oauth/callback` on any port. Enter the client secret too: although Google documents it as optional for Desktop clients, Google's token endpoint is reported to reject Desktop sign-ins without it.
- For a **Web application** OAuth client, register an exact `http://127.0.0.1:<port>/oauth/callback` redirect URI and enter that same fixed port in BlindDrop.
- BlindDrop sends `access_type=offline` and `prompt=consent` so repeat sign-ins still receive a refresh token.
- Enter the exact API origin (such as `https://www.googleapis.com` or another `https://<api>.googleapis.com` host) and exact scopes before clicking **Save and connect** (Google requires at least one scope; do not use `openid`, `email`, or `profile` identity scopes for API-only access).

### Dropbox

- Register an exact callback URI including a fixed port (`http://127.0.0.1:<port>/oauth/callback`) in the Dropbox App Console and set that same fixed port in BlindDrop.
- BlindDrop sends `token_access_type=offline` so Dropbox returns a refresh token.
- A PKCE public client (`clientAuth: "none"`) does not need an app secret.
- File uploads and downloads use `https://content.dropboxapi.com` and need their own connection separate from RPC calls on `https://api.dropboxapi.com`.

## Token caching, rotation, and errors

- **Access token cache:** Access tokens stay inside BlindDrop's memory until the provider's `expires_in` elapses (or for the rest of the session if `expires_in` is omitted). A `401` from the resource API is returned as-is without automatic refresh-and-replay.
- **Refresh token rotation:** When a provider returns a new refresh token during a refresh, BlindDrop saves it to the encrypted vault before making the API request. (In the app, if a rotation happens at the exact moment an unlock rebuilds the app's session snapshot, that narrow one-exchange window can leave the session holding the previous refresh token until the next change or 24-hour renewal — or require **Sign in again…** if the provider revokes reused tokens.)
- **Refused sign-ins (`SIGN_IN_REFUSED`):** If the token endpoint rejects the grant or client credentials (an OAuth error object on 4xx or HTTP 200, including provider-specific codes like GitHub's `bad_refresh_token`, or a `401` challenge), BlindDrop sends nothing to the API and returns `SIGN_IN_REFUSED` so the agent knows you need to sign in again or update the connection. Rate limits (`429`) and temporary server errors (`temporarily_unavailable`, `server_error`, `slow_down`) remain `UPSTREAM_ERROR`.

## CLI OAuth login

If you use the optional CLI without the Mac app, you can run browser consent from your terminal with `blinddrop oauth login`:

1. Store the client secret in your vault (skip if your client uses `"clientAuth": "none"`):

```sh
blinddrop secret set google-client-secret
```

2. Save a non-secret login definition JSON file (for example `google-drive.json`):

```json
{
  "issuer": "https://accounts.google.com",
  "authorizationEndpoint": "https://accounts.google.com/o/oauth2/v2/auth",
  "authorizationParameters": { "access_type": "offline", "prompt": "consent" },
  "connection": {
    "origin": "https://www.googleapis.com",
    "allowPrivate": false,
    "enabled": true,
    "auth": {
      "type": "oauth2",
      "tokenEndpoint": "https://oauth2.googleapis.com/token",
      "grant": "refresh_token",
      "clientId": "YOUR_CLIENT_ID.apps.googleusercontent.com",
      "clientAuth": "body",
      "clientSecret": "google-client-secret",
      "refreshSecret": "google-drive-refresh",
      "scope": "https://www.googleapis.com/auth/drive.readonly"
    }
  }
}
```

You can also store the client ID inside your vault and reference it with `"clientIdSecret"` instead of a literal `"clientId"` (provide one or the other, not both). Add `"redirectPort": 53682` at the top level if your provider requires a fixed callback port, or optional `"audience"` / `"resource"` strings inside `auth` if your provider expects them.

3. Run `oauth login` (add `--no-browser` to print the authorization URL instead of launching your browser automatically):

```sh
blinddrop oauth login google-drive ./google-drive.json
```

Unlock your vault at the prompt, approve in the browser, and wait for the terminal to print `OAuth grant and connection saved for the next session.` (The browser callback page only confirms receipt; wait for the CLI message before closing the terminal.)
