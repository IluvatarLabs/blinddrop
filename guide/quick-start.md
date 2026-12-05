# Quick start

Go from a fresh install to your first authenticated agent request in a few minutes.

If you have not installed BlindDrop yet, start with [Install](install.md).

## With the Mac app

### 1. Create a vault

Open **BlindDrop.app**. On the Welcome screen, click **Create a new vault**.

1. Choose a vault name (default: `default`) and location (default: `~/.config/blinddrop/vault.enc`).
2. Enter a strong passphrase and confirm it.
3. Check **I understand there is no recovery** — vaults are encrypted locally and nobody can reset a lost passphrase — and click **Create vault**.

BlindDrop opens your unlocked workspace.

### 2. Add a service

Click **New connection** (`⌘N`) in the toolbar.

1. Pick a service from the template chooser — use the **Filter services** box to jump straight to **GitHub**, **Anthropic**, **OpenAI**, **Stripe**, **Cloudflare**, **Vercel**, or any of the 46 bundled templates.
2. Paste your API key or token into the protected credential field (or click **Get a key** to open the provider's key page in your browser).
3. Click **Add connection** (or **Save and connect** for OAuth templates).

Already have keys in a `.env` file? Use **Import .env…** (`File → Import .env file…`) — BlindDrop recognizes standard variable names like `OPENAI_API_KEY` or `STRIPE_SECRET_KEY` and offers ready connections you can create with one confirmation.

For most templates, BlindDrop immediately runs a read-only test request through the same path an agent uses and shows the provider's HTTP status right in the connection details.

### 3. Connect your agent app

Open **Settings** (`⌘,`) and go to the **Sessions** tab.

1. Leave **Agent access** turned on.
2. Find your coding agent (**Claude Code**, **Codex**, **Grok Build**, or **Gemini CLI**) and click **Install**.
3. Follow the one-time activation step shown on that row:
   - **Claude Code:** start a new session or run `/reload-plugins`.
   - **Codex:** start a new session and review the plugin and hook when Codex asks.
   - **Grok Build:** restart Grok Build or run **Developer: Reload Window**.
   - **Gemini CLI:** start a new session.
4. For any other MCP-capable agent app (such as VS Code Copilot, Claude Desktop, Devin Desktop, Kiro, or Zed), click **Copy MCP settings** under **Other agent apps** and paste the entry into that app's MCP config. See [Connecting agent apps](agent-apps.md#other-agent-apps).

Claude Code and Codex have been used with BlindDrop in real sessions on the Mac, and Claude Code on Linux. Grok Build, Gemini CLI and the apps under **Other agent apps** have not yet run an agent session with it; [Connecting agent apps](agent-apps.md#supported-agent-apps) lists what has been checked for each.

### 4. Make your first authenticated call

Start a new session in your agent app and ask it to use the connection by name. For example, if you added a `github` connection:

> Use my `github` connection in BlindDrop to check which GitHub user it authenticates as.

When your agent app asks permission to run BlindDrop's MCP tools (`list_connections` and `execute_http`), approve them.

Here is what happens behind the scenes:

1. The agent calls `list_connections`, which returns your connection name, its service origin, and a ready-to-use request example — never your token.
2. The agent calls `execute_http` with `"connection": "github"` and `"path": "/user"`.
3. BlindDrop attaches your real token over HTTPS, checks that the response does not echo the token, and returns the API response to the agent.

You can see the call recorded (timestamp, connection, tool, and HTTP status — never the key or body) under **Activity** in BlindDrop.

### Daily routine from here

You do not need to start a session or unlock BlindDrop in advance:

- **Closing the window** keeps BlindDrop running in the menu bar so agents can keep working. Click the menu-bar icon (or Dock icon) to reopen the window.
- **If BlindDrop is locked** when an agent makes a call, BlindDrop brings up its unlock prompt automatically and the agent waits up to 20 seconds for you to unlock.
- **If BlindDrop is quit**, an agent call through an app-managed integration launches it in the background and waits up to 8 seconds for it to start.
- **Lock All (`⌘L`)** locks every vault and immediately revokes agent access. **Quit (`⌘Q`)** stops BlindDrop altogether.

## With the CLI (optional)

If you installed the [CLI tarball](install.md#optional-cli) instead of the Mac app, you can initialize a vault, add a key, and make a test call in your terminal. Passphrases and keys are entered at hidden prompts:

```sh
blinddrop init
blinddrop secret set github-pat
blinddrop connection set github \
  --origin https://api.github.com \
  --auth bearer --secret github-pat
```

Run an HTTP request using the example script included with the CLI package (adjust the path if you installed from a source checkout):

```sh
blinddrop run github -- node "$HOME/.local/lib/node_modules/blinddrop/examples/request.mjs" /user
```

Enter your vault passphrase when prompted. BlindDrop prints the HTTP status and your GitHub user details, then stops its temporary helper as soon as the command exits.

To open the full browser interface from the CLI, run:

```sh
blinddrop ui
```

## What's next

- [Adding services](services.md) — see all bundled templates, `.env` import, groups, and custom connections
- [Connecting agent apps](agent-apps.md) — pre-approving tools, deny rules, and host-specific details
- [Unlocking, Touch ID, and locking](unlocking-and-locking.md) — set up Touch ID, separate vaults, and automatic locking
- [Programs and SDKs](programs-and-sdks.md) — run official SDKs and scripts through BlindDrop
