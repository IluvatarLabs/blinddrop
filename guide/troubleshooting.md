# Troubleshooting

Common problems organized by what you see.

## macOS blocks opening BlindDrop ("unidentified developer")

**Cause:** Mac app releases before 0.7.0 are not signed or notarized, so macOS Gatekeeper blocks their first launch. From 0.7.0, the app is signed with Developer ID and notarized by Apple.

**Fix:** Install the [latest release](https://github.com/IluvatarLabs/blinddrop/releases/latest). To open an older release anyway, follow [Apple's instructions for opening an app from an unidentified developer](https://support.apple.com/en-us/102445): after attempting to open `BlindDrop.app`, open **System Settings → Privacy & Security**, scroll to Security, and click **Open Anyway**. Move `BlindDrop.app` into `/Applications` before opening it. If macOS blocks 0.7.0 or later, please report it on [Issues](https://github.com/IluvatarLabs/blinddrop/issues) with the message macOS shows.

## BlindDrop says it did not start

**What you see:** a box titled "BlindDrop did not start" (also printed to the terminal, if you started BlindDrop from one) that names an environment variable, a command-line switch or an IPC channel.

**Cause:** From 0.7.1 BlindDrop does not start in three cases, on every system:

- **`NODE_DEBUG`, `NODE_COMPILE_CACHE` or `ELECTRON_ENABLE_LOGGING` is set** in the environment it was started with, even to an empty value. Each is read before BlindDrop's own code runs: `NODE_DEBUG` would print requests, credentials included, to the program that started BlindDrop; `NODE_COMPILE_CACHE` would load BlindDrop's code from a folder that program chose; `ELECTRON_ENABLE_LOGGING` would print the window's address, which carries its access token.
- **Its command line holds a switch it does not use**, anything starting with `-` or `--` (also `/` on Windows) other than BlindDrop's own `--vault`. Some switches would let the program that started BlindDrop debug it, log what it handles or send its window through a proxy, so BlindDrop accepts none it does not need.
- **It was started through a Node.js IPC channel** (`NODE_CHANNEL_FD`, `NODE_UNIQUE_ID`), which would let the program that started it answer for every port BlindDrop listens on.

Starting BlindDrop from Finder, the Dock, the app menu, a terminal, at login or through an agent does none of these. If you did not set the variable or add the switch yourself, a program on your account started BlindDrop with it.

The IPC channel case is fixed by starting BlindDrop yourself, any of those ways, instead of through the program that started it.

**Fix:** Start BlindDrop without the variable or switch named in the message.

- **Mac:** remove the variable from your shell profile, or from `launchctl` (`launchctl unsetenv NODE_DEBUG`), or start BlindDrop from Finder or the Dock. Remove a switch from the script or command that starts it (for example `open -a BlindDrop --args …`).
- **Linux:** remove the variable from your shell profile, `~/.profile`, `~/.config/environment.d/` and the user session (`systemctl --user unset-environment NODE_DEBUG`), then log out and back in. Remove a switch from the `.desktop` file or script that starts BlindDrop.
- **Windows:** remove the variable in **Settings → System → About → Advanced system settings → Environment Variables** (user and system), then sign out and back in. Remove a switch from the shortcut's **Target** (right-click the shortcut → **Properties**).

## Touch ID / Without asking turned off after the upgrade to 0.7.1

**Cause:** On its first start, the signed 0.7.1 Mac app deletes the Keychain item an earlier version made, and then clears the passphrases sealed with it, which no longer open. An item an unsigned release made could be read by any program running that release's Electron; the next item is made under the signed app. A message lists the vaults it affected.

**Fix:** Unlock each vault with its passphrase and turn **Touch ID** or **Without asking** back on in **Settings → Vaults → Unlock**. If macOS could not delete the item (for example while the keychain is locked), BlindDrop changes nothing, keeps Touch ID and Without asking working as before, and tries again at its next start.

## BlindDrop 0.7.0 opens no vault after going back from 0.7.1

**Cause:** A connection has a private certificate authority (**Trust a private certificate authority for this service**, `tls.certificateAuthoritySecret` in JSON), which 0.7.0 cannot read. 0.7.0 then cannot read the connections file at all, so every unlock fails with `STORAGE_ERROR` ("A local storage operation failed."). Nothing is lost.

**Fix:** Reinstall 0.7.1. To go back to 0.7.0 anyway, first remove the certificate authority from each such connection in 0.7.1.

## Agent returns `VAULT_LOCKED` or timed out waiting for unlock

**Cause:** The connection needs a vault that is currently locked, and the vault was not unlocked within the 20-second wait (or you cancelled the prompt).

**Fix:**

- Unlock the vault in **BlindDrop.app** (or click **Unlock vault** / **Unlock required vaults…** on the connection) and let the agent try again. Nothing was sent to the provider while the vault was locked.
- If you want a specific vault to unlock with a touch or automatically when an agent calls, see [Unlocking, Touch ID, and locking](unlocking-and-locking.md#unlock-modes-desktop-app).
- If you are using `blinddrop ui` in a browser tab rather than the Mac app, unlock requests only appear when the tab refreshes (every 15 seconds or when you focus the tab); bring the tab forward and unlock.

## Agent says "Agent access is turned off in BlindDrop"

**Cause:** **Settings → Sessions → Agent access** is switched off.

**Fix:** Open **Settings** (`⌘,`) → **Sessions** and turn **Agent access** back on.

## Agent says "BlindDrop's agent endpoint did not start within 8 seconds" or "BlindDrop is not running"

**Cause:**

- **`BlindDrop is not running.`:** Your MCP host is running the standalone `blinddrop` CLI from `PATH` instead of the runtime bundled in `BlindDrop.app`, and neither **BlindDrop.app** nor `blinddrop ui` is currently running.
- **`BlindDrop's agent endpoint did not start within 8 seconds.`:** `BlindDrop.app` was launched in the background by the agent, but did not finish starting its local endpoint within 8 seconds (for example, macOS blocked the app from opening, or a startup error occurred).

**Fix:**

1. Open **BlindDrop.app** directly from `/Applications` (or start `blinddrop ui` if using the CLI) and confirm it starts cleanly.
2. In **Settings → Sessions**, verify **Agent access** is on and click **Update** on your agent app's row if you moved `BlindDrop.app`.
3. Do not run **BlindDrop.app** and `blinddrop ui` at the same time — both write `~/.config/blinddrop/session.json`, and quitting one deletes the session file until the other writes it again.

## Connection fails with `SECRET_INVALID`

**Cause:** The stored credential contains a character that cannot be sent in an HTTP header (such as a control character or a non-Latin-1 character accidentally pasted alongside the key). Nothing was sent to the provider.

**Fix:** Open the connection in BlindDrop, click **Edit secret…** (`⌘R`), copy the raw API key cleanly from your provider's dashboard, paste it again, and save. (Single-line secret fields automatically strip pasted line breaks, but stray non-ASCII characters still need to be replaced.)

## OAuth connection fails with `SIGN_IN_REFUSED` or "provider returned no refresh token"

**Cause:**

- **`SIGN_IN_REFUSED`:** The provider's token endpoint rejected the saved refresh token or client credentials (for example, the grant expired, you revoked the app, or a rotated token was invalidated). Nothing was sent to the API.
- **`UNSUPPORTED_RESPONSE` during Save and connect:** The provider returned an access token without a refresh token.

**Fix:**

- For `SIGN_IN_REFUSED`: edit the connection (`⌘E`) and click **Sign in again…** to complete browser consent again.
- For missing refresh token:
  - **GitHub (OAuth app):** include `offline_access` in scopes or enable **expiring user tokens** in the GitHub OAuth app settings.
  - **Google APIs:** make sure you entered the client secret (even for a Desktop client) and at least one API scope.
  - **Dropbox:** ensure `token_access_type=offline` is sent (the Dropbox template sets this automatically) and the exact fixed callback port matches your Dropbox App Console redirect URI.

## Request fails with `RESPONSE_BLOCKED`

**Cause:** BlindDrop detected the connection's stored credential (or the session token) inside the upstream provider's response headers or body and withheld the response to keep the key out of the agent's context.

**Common cases and fixes:**

- **Twilio:** You used your Account SID (`AC…`) as the Basic username. Twilio echoes the Account SID in every response. Create a Twilio **API Key** (`SK…` + secret) instead and store those in the Twilio connection.
- **Postmark:** The agent called `GET /server`, which returns the server's API tokens in JSON. Use other endpoints such as `GET /stats/outbound`.
- **Very short or common secret value:** If a test or custom secret is a short word (like `test` or `1234`), ordinary API responses containing that substring will be blocked. Use a realistic, high-entropy credential.

## Agent does not see BlindDrop's tools — or sees them twice

**Cause:**

- **Tools missing:** The agent session was started before you clicked **Install** in **Settings → Sessions**, or the host still needs its one-time reload/approval step.
- **Tools listed twice:**
  - In **Claude Code**: BlindDrop is installed both via **Settings → Sessions** and via a plugin directory or another marketplace.
  - In **Grok Build**: BlindDrop is installed for both Claude Code and Grok Build while **Include Third-Party Plugins, Skills, and Other Configs** is on. Grok Build may then start only Claude Code's copy; a separate Grok Build copy is only needed if third-party imports are off or Claude Code's integration is removed.

**Fix:**

- Start a fresh session in Claude Code (or run `/reload-plugins`), Codex, or Gemini CLI; restart Grok Build or run **Developer: Reload Window**.
- If tools appear twice, remove one copy (from **Settings → Sessions → Remove**, or uninstall the extra marketplace/directory copy in Claude Code).

## `run --app` fails inside Claude Code or Codex

**Cause:** Sandboxed shells block loopback network connections (and in Claude Code, a `Read(~/.config/blinddrop/**)` deny rule blocks reading `session.json`).

**Fix:** Allow that command to run outside the shell sandbox using your host's permission settings, or use `execute_http` directly when an SDK is not needed.

## `PORT_UNAVAILABLE` error

**Cause:** BlindDrop could not bind a local port:

- **OAuth callback:** the fixed callback port of an OAuth connection (`redirectPort`) is already in use by another process.
- **`blinddrop ui --port`:** the port you passed is in use or refused.
- **Session port** (**Settings → Sessions**, `blinddrop serve --http --port`, `blinddrop run --port`): when the chosen port is busy, BlindDrop moves to the next free port on its own, so this error means it found no free port to move to, or the system refused the port.

**Fix:**

- For OAuth: pick another free port, update the registered redirect URI at your provider to match, and try **Save and connect** again.
- For `blinddrop ui`: pass another port, or leave out `--port` to let the OS choose a free one.
- For the session port: change the port in **Settings → Sessions**, or pass `--port 0` on the CLI to let the OS choose a temporary free port.

## Modal connection fails with `UPSTREAM_ERROR` or `UNSUPPORTED_OPERATION`

**Cause:**

- **`UNSUPPORTED_OPERATION`:** The agent called `execute_http` (or `run --app`) on a Modal Function connection, or called `invoke_modal_function` on a non-Modal connection.
- **`UPSTREAM_ERROR` immediately on every call:** The target Modal Function was deployed with a Modal Python SDK older than `1.2` (BlindDrop uses Modal's JavaScript SDK, which sends CBOR arguments and cannot read pickled results from older deployments).
- **`DESTINATION_DENIED`:** `MODAL_SERVER_URL` or a local Modal profile's `server_url` is set to a non-default URL.

**Fix:**

- For a deployed Function, use `invoke_modal_function` and redeploy the Function with **Modal Python SDK 1.2 or later**.
- For an HTTPS Modal web endpoint, create a **Modal web endpoint** connection (reached from the Modal template sheet) and call it with `execute_http`.

## A registered vault shows "File missing"

**Cause:** The `.enc` file was moved, renamed, or deleted outside BlindDrop.

**Fix:** Click **Locate…** on the Unlock screen, or **Locate file…** in **Settings → Vaults**, and select the moved file or an encrypted backup. Your vault name and connection references stay intact.

## Touch ID / Without asking shows "Unreadable"

**Cause:** `~/.config/blinddrop/quick-unlock.json` is damaged or unreadable.

**Fix:** Open **Settings → Vaults → Unlock** and select **Passphrase** for any vault. This resets `quick-unlock.json` cleanly and returns every vault to **Passphrase** without affecting your encrypted vault files. You can then re-enable **Touch ID** or **Without asking** on unlocked vaults.

## Forgot vault passphrase

There is no recovery bypass. If you have an earlier encrypted backup whose passphrase you remember, open that backup via **Open a backup…** or **File → Open vault…**. Otherwise, create a new vault and generate new keys at your providers.
