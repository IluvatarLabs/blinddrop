# Connecting agent apps

BlindDrop connects to coding agents through a local stdio MCP server (`blinddrop agent`) bundled inside `BlindDrop.app`.

Once you connect an agent app in **Settings → Sessions**, you do not need to copy tokens, edit ports, or reload your host when you lock, unlock, or edit connections.

## Supported agent apps

Open **Settings** (`⌘,`) → **Sessions** in **BlindDrop.app**.

| Agent app | Setup method | What it installs | Session status |
|---|---|---|---|
| **Claude Code** | **Install** in Settings → Sessions | Skill, MCP server, guard hook | Verified in real sessions on macOS and Linux |
| **Codex** (Mac app or local CLI) | **Install** in Settings → Sessions | Skill, MCP server, guard hook (shell commands only) | Verified in real sessions on macOS; not yet on Linux |
| **Grok Build** (formerly Cursor) | **Install** in Settings → Sessions | Skill, MCP server (no guard hook) | Plugin, skill, and MCP handshake verified in Grok Build 3.33.23; live model turn not run |
| **Gemini CLI** | **Install** in Settings → Sessions | Skill, MCP server, guard hook | Install/update/remove verified with Gemini CLI; live model session not run |
| **Other agent apps** | **Copy MCP settings** in Settings → Sessions | MCP server + instructions (no skill or guard hook) | Configuration checked on VS Code and Claude Desktop, MCP handshake on Kiro; live model turns not run |

On Windows, **Install** adds only the skill and the MCP server for any agent app, with no guard hook, and agents are not given a `run --app` command: running programs and SDKs through BlindDrop is not available on Windows yet.

For all four managed hosts, BlindDrop uses each host's own plugin, extension, or local plugin folder and leaves your unrelated plugins, skills, MCP servers, and settings untouched. Every launch of **BlindDrop.app** refreshes installed integrations automatically (and retries failed refreshes every 5 minutes), so moving or upgrading the app keeps them working.

If your team runs a [BlindDrop Team](team.md) host, joining it in **Settings → Team** adds a second MCP server, `blinddrop-team`, to the same four apps with each host's own `mcp add` command (Grok Build: its own local plugin folder); **Leave** removes it. It does not change the integration installed here. It is not refreshed at launch: if you move the app, click **Update** in Settings → Team.

## Claude Code

1. Open **Settings → Sessions** and click **Install** next to **Claude Code**.
2. Start a new Claude Code session or run `/reload-plugins`.
3. Approve BlindDrop's tools when Claude Code asks.

### Pre-approve tools and add deny rules (optional)

BlindDrop never writes to `~/.claude/settings.json` — permissions belong to your host. To allow BlindDrop's MCP tools without being prompted every time and add a host-level deny rule blocking direct reads of BlindDrop's config folder (including `@`-file mentions that hooks do not see), merge this into `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": [
      "mcp__plugin_blinddrop_blinddrop__*"
    ],
    "deny": [
      "Read(~/.config/blinddrop/**)",
      "Edit(~/.config/blinddrop/**)"
    ]
  }
}
```

> [!NOTE]
> If you use `blinddrop run --app` inside Claude Code's sandboxed Bash, the `Read(~/.config/blinddrop/**)` deny rule and Bash's loopback network restriction can prevent `run --app` from reading `session.json` or reaching BlindDrop's local port. See [Programs and SDKs](programs-and-sdks.md#sandboxed-shells).

### Loading the plugin from a plugin directory

You can also load BlindDrop's plugin directly from a local checkout or plugin directory:

```sh
claude --plugin-dir /path/to/blinddrop/plugin
```

Its launcher script (`scripts/blinddrop.sh`) automatically looks for:

1. The runtime bundled inside `/Applications/BlindDrop.app` or `~/Applications/BlindDrop.app` on macOS, or `/usr/lib/blinddrop`, `/opt/BlindDrop`, or `~/.local/opt/BlindDrop` on Linux.
2. A `blinddrop` CLI on your `PATH` (with Node `22.13+` or `23.5+`).
3. Otherwise it reports that BlindDrop is not installed.

**Settings → Sessions** detects a Claude Code copy installed from another marketplace or directory and does not offer a second install (which would list BlindDrop's tools twice).

## Codex

1. Open **Settings → Sessions** and click **Install** next to **Codex**.
2. Start a new Codex session.
3. Review the plugin and its guard hook when Codex asks. Codex asks you to review again whenever the plugin changes (for example, after an upgrade or moving `BlindDrop.app`).
4. Approve BlindDrop's tools when Codex asks, or pre-approve them in `~/.codex/config.toml`:

```toml
[plugins."blinddrop@blinddrop-desktop".mcp_servers.blinddrop]
default_tools_approval_mode = "approve"
```

## Grok Build (formerly Cursor)

1. Open **Settings → Sessions** and click **Install** next to **Grok Build**.
2. Restart Grok Build or run **Developer: Reload Window**.
3. Approve BlindDrop's tools when Grok Build asks.

Important details for Grok Build:

- **What it covers:** BlindDrop copies its local plugin into `~/.cursor/plugins/local/blinddrop`, which is read by **Grok Build's editor** and the **legacy Cursor CLI** (`cursor-agent`). Grok Build's standalone terminal app (`grok`) reads `~/.grok/plugins/` instead and is not configured by BlindDrop.
- **No guard hook:** BlindDrop does not currently install its guard hook into Grok Build's local plugin folder.
- **Enterprise plans:** An administrator must enable **Allow local plugin imports** (**Dashboard → Settings → Marketplace and plugins**).
- **If Claude Code is also installed:** Grok Build's **Include Third-Party Plugins, Skills, and Other Configs** setting is on by default and can load BlindDrop from your Claude Code installation. With both copies installed, Grok Build may start only Claude Code's copy. You only need this separate copy if you turn third-party imports off or remove Claude Code's integration.
- **Verification note:** Local plugin loading, skill loading, and the `blinddrop agent` MCP handshake (`initialize` and `tools/list`) were verified in Grok Build 3.33.23; a live model turn requires signing in to Grok Build.

## Gemini CLI

1. Open **Settings → Sessions** and click **Install** next to **Gemini CLI** (runs `gemini extensions link` against BlindDrop's staged extension folder).
2. Start a new Gemini CLI session.
3. Approve BlindDrop's tools when Gemini CLI asks.

Gemini CLI receives the skill, the MCP server, and the guard hook on its `BeforeTool` event (`read_file`, `write_file`, `replace`, and `run_shell_command`).

If the Gemini CLI line says BlindDrop could not read its integration status, update Gemini CLI: version 0.39.1 prints no extension list to a program that runs it, so BlindDrop cannot tell whether its extension is installed (0.36.0 and 0.72.0 do).

**Verification note:** Installing, updating, and removing the extension were verified with Gemini CLI 0.36.0. A Gemini CLI session with BlindDrop has not been run yet.

## Other agent apps

For any agent app that supports local stdio MCP servers and is not managed directly by Settings:

1. Open **Settings → Sessions**.
2. Under **Other agent apps**, click **Copy MCP settings**. This copies a standard `mcpServers` JSON block pointing directly at your installed `BlindDrop.app` executable and bundled runtime (`ELECTRON_RUN_AS_NODE=1`) — no CLI on `PATH` needed.
3. Paste the entry into your agent app's MCP config file:

| Agent app | Config location | Key to place `blinddrop` under | Verified |
|---|---|---|---|
| **VS Code** | Command Palette → **MCP: Open User Configuration** (`~/Library/Application Support/Code/User/mcp.json`), or `code --add-mcp '<json>'` (pass the inner server object with `"name": "blinddrop"`, without the `mcpServers` wrapper) | `servers` (place the `blinddrop` entry under `servers`, not `mcpServers`; `"type": "stdio"` is optional) | `code --add-mcp` and startup registration verified on VS Code 1.149.0; live chat turn requires GitHub Copilot sign-in |
| **GitHub Copilot CLI** (also auto-discovered by VS Code) | `~/.copilot/mcp-config.json` | `mcpServers` (add `"type": "stdio"` to the entry) | Auto-discovery verified on VS Code 1.149.0; live Copilot CLI / chat turn not run |
| **Claude Desktop** | **Settings → Developer → Edit Config** (`~/Library/Application Support/Claude/claude_desktop_config.json`), then restart | `mcpServers` | Config schema and startup parse verified on Claude Desktop 18.35363.0; MCP launch waits for account sign-in |
| **Devin Desktop (formerly Windsurf)** | `~/.config/devin/mcp_config.json` | `mcpServers` | Not yet verified |
| **Kiro** | `~/.kiro/settings/mcp.json` (do not use `kiro --add-mcp`, which writes `User/mcp.json` ignored by Kiro's agent) | `mcpServers` | Startup load and MCP handshake (`initialize`, `tools/list`, 4 tools) verified on Kiro 1.6.32; live model turn requires Kiro sign-in |
| **Zed** | `~/.config/zed/settings.json` (open via `zed: open settings file`) | `context_servers` (place the flat `blinddrop` entry — `command`, `args`, `env` — directly under `context_servers`, not under `mcpServers`) | Schema and path verified on Zed 1.31.0; live launch not run |

These apps receive BlindDrop's MCP tools and built-in MCP server instructions (including the exact `run --app` command on macOS and Linux), without the skill or guard hook.

## What happens when an agent calls BlindDrop

The MCP host runs `blinddrop agent`, which handles the MCP handshake and tool list immediately — even if BlindDrop is locked or closed — and reads `~/.config/blinddrop/session.json` for each tool call:

- **App not running:** When launched from `BlindDrop.app`'s bundled runtime (or `scripts/blinddrop.sh`), `blinddrop agent` launches `BlindDrop.app` in the background (locked) and waits up to **8 seconds** for its endpoint to start. When launched from a standalone CLI on `PATH`, it reports `BlindDrop is not running.`
- **Vault locked:** The app returns `VAULT_LOCKED` immediately without sending anything upstream and shows the unlock prompt (or handles Touch ID / Without asking first). `blinddrop agent` retries the call every second for up to **20 seconds**, stopping at once if the host cancels. If you unlock in time, the original call completes seamlessly.
- **Missing connection:** When a task needs a service `list_connections` does not show, an agent can call `request_connection` with a bundled template ID (or `custom`) and a short reason — never an origin, header, or value. BlindDrop brings its window forward as it does for an unlock and opens **New connection** prefilled with that template and the agent's reason once the workspace is showing, nothing else is open, and no unlock is waiting. If BlindDrop is locked or on Welcome, the request waits: that screen shows "An agent asked for a connection to NAME." with **Dismiss**, and the form opens after you unlock or create a vault. If another dialog is open, the workspace shows the request with the agent's reason, **Add…**, and **Dismiss**, and the form opens once BlindDrop is free. Another call for the same template while one waits changes nothing (for **Custom**, only one with the same reason); at most 50 requests wait. The call returns immediately without reporting whether you save the connection; the request ends when its form opens or you dismiss it, survives a lock, and clears when **Agent access** is turned off or BlindDrop quits. CLI `blinddrop serve` does not list `request_connection`.
- **Agent access off:** Turning off **Agent access** in **Settings → Sessions** removes `session.json`, replaces the session token (stopping any running `run --app` commands), clears waiting connection requests, and causes agent calls to report `Agent access is turned off in BlindDrop.` without launching the app.
- **No accidental replays:** Once a request has been written to the app, BlindDrop never automatically retries an ambiguous failure or timeout.

## What the guard hook covers

The guard hook steers agents away from BlindDrop's own files (`~/.config/blinddrop/`). It denies reads, edits, writes, and shell commands that name that path — even as text (for example, searching source code for `.config/blinddrop`). It does not block project files such as `.env.example` or certificates.

| Host | Tools checked by guard hook |
|---|---|
| **Claude Code** | `Read`, `Edit`, `Write`, `Bash` |
| **Codex** | Shell commands only (`Bash`); Codex sends file edits as `apply_patch`, which the guard does not inspect |
| **Gemini CLI** | `read_file`, `write_file`, `replace`, `run_shell_command` |
| **Grok Build** | None |

On Windows, no agent app gets the guard hook.

Hooks are guidance, not a security boundary. See [Overview](overview.md#what-blinddrop-does-not-protect-against).

## Manual CLI MCP setups (without the Mac app)

If you use the optional CLI without **BlindDrop.app**:

- **With `blinddrop ui` running in your browser:** Configure your host to run `blinddrop agent` over stdio:

```json
{
  "mcpServers": {
    "blinddrop": {
      "command": "blinddrop",
      "args": ["agent"]
    }
  }
}
```

- **Independently launched HTTP MCP session (no terminal inside the host):** Start a finite session in your own terminal:

```sh
blinddrop serve --http --allow github --ttl 3600
```

Unlock at the hidden prompt. BlindDrop prints JSON containing `mcpUrl`, `connections`, `token`, and `expiresAt`. Configure your Streamable HTTP MCP client with that URL and `Authorization: Bearer <token>`. Stopping the process or reaching `--ttl` (1–86,400 seconds; default 3,600) ends the session.

- **Terminal-launched stdio MCP session:**

```json
{
  "mcpServers": {
    "blinddrop": {
      "command": "/path/to/.local/bin/blinddrop",
      "args": ["serve", "--allow", "github", "--ttl", "3600"]
    }
  }
}
```

Repeat `--allow` for additional exact connection names (no wildcards). For headless launchers with no controlling terminal, pass the passphrase on an inherited file descriptor using `--password-fd 3` (no passphrase environment variable is supported).
