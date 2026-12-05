# BlindDrop agent plugin

Agents reach for the key file because nothing better is in front of them. This
plugin puts something better in front of them: the skill that explains how to
use a credential without seeing it, BlindDrop's MCP server, `blinddrop agent`,
which carries each tool call to the BlindDrop app, and a `PreToolUse` hook that
steers tool calls away from BlindDrop's own files.

It contains no credential and no policy of its own. Everything it can do comes
from the connections the owner set up in BlindDrop.

| Component | Path | What it does |
|---|---|---|
| Skill | `skills/blinddrop/SKILL.md` | How to use `list_connections` and its per-connection guidance, `execute_http`, `invoke_modal_function` and `request_connection`, `run --app` for SDKs and CLIs, and what to do when a connection is locked or missing |
| MCP server | `.mcp.json` | Runs `blinddrop agent`, a local stdio MCP server that forwards each tool call to the BlindDrop app |
| Guard hook | `hooks/hooks.json`, `scripts/guard.mjs` | `PreToolUse` on `Read`, `Edit`, `Write` and `Bash`: denies a call that targets BlindDrop's own files and names the tool to use instead |
| Launcher | `scripts/blinddrop.sh` | For a plugin installed from a plugin directory: runs the MCP server, the guard and `run --app` with BlindDrop's runtime |

The app-managed integration runs `blinddrop agent` and the guard with the app's
bundled runtime, so normal Mac use needs no external Node or shell PATH setup.
A plugin installed from a plugin directory runs them through
`scripts/blinddrop.sh`, which uses, in order:

1. the runtime bundled in `BlindDrop.app` (`/Applications` or
   `~/Applications` on macOS) or the packaged Linux app (`/usr/lib/blinddrop`,
   `/opt/BlindDrop`, or `~/.local/opt/BlindDrop`);
2. the `blinddrop` CLI on PATH, with Node `^22.13.0 || >=23.5.0`;
3. otherwise it fails with "BlindDrop is not installed" and where to get it.
   Claude Code shows the MCP server as failed and the hook as a non-blocking
   hook error; the tool call itself goes ahead.

## Install

In BlindDrop.app, open **Settings → Sessions**. Use **Install**, **Update** or
**Remove** for Claude Code, Codex, Grok Build or Gemini CLI. The host must
already be installed. **Configured** means installed configuration, not a
verified authenticated request. Remove disables this integration without
deleting vaults or connections.

| Host | How the app installs BlindDrop | What it gets |
|---|---|---|
| Claude Code | Its plugin commands, at user scope, from a local marketplace the app keeps | Skill, MCP server, guard hook |
| Codex | Its plugin commands, from the same local marketplace | Skill, MCP server, guard hook (shell commands only, below) |
| Gemini CLI | `gemini extensions link`, to an extension folder the app keeps | Skill, MCP server, guard hook |
| Grok Build (formerly Cursor): its editor and the legacy Cursor CLI | A copy of the plugin in `~/.cursor/plugins/local/blinddrop`, the local plugin folder they read | Skill, MCP server; no guard hook |

The app changes only its own plugin, extension or folder. Unrelated plugins,
extensions, skills, MCP servers and settings are preserved, and no host
settings file is edited.

On Windows the app installs only the skill and the MCP server for each host,
with no guard hook, and agents are given no `run --app` command: running SDKs
and command-line programs through BlindDrop is not available on Windows yet.
The Windows build has never been run on Windows.

Grok Build's terminal app (`grok`) loads local plugins from `.grok/plugins/`
and `~/.grok/plugins/` instead, so the app does not set it up. On Enterprise,
local plugins load only once an admin turns on **Allow local plugin imports**
(Dashboard → Settings → Marketplace and plugins), which is off by default there
([Grok's plugin documentation](https://docs.grok.com/build/agents-window/plugins)).

Grok Build's **Include Third-Party Plugins, Skills, and Other Configs** setting
(Grok Build Settings → Agents → Third-Party Imports) is on by default and can
load BlindDrop from Claude Code's installed plugins. With both Claude Code's
copy and the app's Grok Build copy installed, Grok Build may start only Claude
Code's copy. The Grok Build row reports only the app's own copy, and notes this
while BlindDrop is installed for Claude Code.

Grok Build 3.33.23 has loaded the local plugin and its skill and completed the
`blinddrop agent` MCP handshake and `tools/list`. Installing, updating and
removing the Gemini CLI extension have been run with Gemini CLI. Neither a
signed-in Grok Build session nor a Gemini CLI session has yet made a call
through BlindDrop.

Each launch of the app refreshes an installed integration, so a moved,
replaced or upgraded app keeps working. Gemini CLI reads the linked folder
directly, so the refresh only updates that folder.

After an install or update, once:

- start a new Claude Code session or run `/reload-plugins`; start a new Codex
  or Gemini CLI session; restart Grok Build or run **Developer: Reload
  Window**;
- approve BlindDrop's tools in each host (below);
- in Codex, review the plugin and its hook when Codex asks. Codex asks again
  whenever the plugin changes, as after an update or after moving the app.

Nothing else is needed for daily use. Host sessions started with BlindDrop's
earlier HTTP configuration need one new session after the upgrade.

### Approve BlindDrop's tools once

Claude Code asks permission the first time each BlindDrop tool runs. To allow
them in every session, add this rule to `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": ["mcp__plugin_blinddrop_blinddrop__*"]
  }
}
```

Codex applies its tool approval setting to the plugin's MCP tools. To approve
them for the app-managed plugin, add this to `~/.codex/config.toml`:

```toml
[plugins."blinddrop@blinddrop-desktop".mcp_servers.blinddrop]
default_tools_approval_mode = "approve"
```

Gemini CLI and Grok Build ask before running an MCP tool; approve BlindDrop's
tools when they ask.

BlindDrop never writes these settings itself: permissions belong to the host.

## How agents reach BlindDrop

The host starts `blinddrop agent` as a local stdio MCP server. It answers the
host's handshake and tool list itself, so a session that starts while BlindDrop
is locked or not running still has BlindDrop's tools. For each tool call, it
reads the session file BlindDrop keeps and forwards the call to the app's local
endpoint. The host configuration holds no URL, port or token, so locking,
unlocking, owner edits, token renewal and port changes need no reload.

- **Locked vault.** A call that needs a locked vault brings up BlindDrop's
  unlock prompt. `blinddrop agent` waits up to 20 seconds for the owner to
  unlock, then completes the call or returns `VAULT_LOCKED`. Nothing is sent
  to the service while the vault is locked.
- **App not running.** When `blinddrop agent` runs from the app's bundled
  runtime, as in an app-managed install or through `scripts/blinddrop.sh`, it
  starts BlindDrop in the background and waits up to 8 seconds for its
  endpoint. Run from the CLI on PATH, it reports that BlindDrop is not
  running.
- **Agent access off.** With **Agent access** turned off in Settings →
  Sessions, calls report that agent access is turned off. Turning it off
  also replaces the session token, which ends the access of commands
  already running under `run --app`.

The endpoint uses a randomly chosen port saved in BlindDrop's settings. If it
is busy, the app uses the next free port and saves it. Settings → Sessions
changes it.

The session token is capability to use the owner's connections through
BlindDrop. It is never the archive passphrase and never a provider key. It
changes when every vault locks, when Agent access is turned off, and at
its 24-hour renewal.

### SDKs and command-line tools

`blinddrop run --app CONNECTION -- COMMAND` runs a command with
`BLINDDROP_BASE_URL`, the connection's base URL on BlindDrop's endpoint, and
`BLINDDROP_TOKEN`, the session token. `--base-url-env NAME` and
`--api-key-env NAME` add the names an SDK reads. It never asks for a
passphrase. A locked connection answers the command's request with HTTP 423
and `VAULT_LOCKED` and brings up the unlock prompt; the agent runs the command
again after the unlock.

Agents get the exact command for their install, so the CLI need not be on
PATH. The app-managed skill names the app's bundled runtime. The skill in a
plugin installed from a plugin directory names
`sh "${CLAUDE_PLUGIN_ROOT}/scripts/blinddrop.sh" run --app CONNECTION -- COMMAND`,
in which Claude Code fills in the plugin's folder. BlindDrop's MCP server
instructions give every host the command for the runtime the server runs on.
On Windows no command is given (above).

Hosts that sandbox shell commands can block `run --app`. In Claude Code's
sandboxed Bash, a command cannot reach a loopback server outside the sandbox
by default, and the suggested `Read(~/.config/blinddrop/**)` deny rule below
also stops it from reading the session file. Such commands run outside the
sandbox through the host's own settings.

### Install from a plugin directory

The plugin also works when Claude Code installs it from a plugin directory or
loads it from a checkout, through `scripts/blinddrop.sh` (above). To load it for
one Claude Code session from a local checkout:

```sh
claude --plugin-dir /path/to/plugin
```

From the repository:

```sh
git clone https://github.com/IluvatarLabs/blinddrop
claude --plugin-dir ./blinddrop/plugin
```

Settings → Sessions recognises BlindDrop installed in Claude Code from another
marketplace, such as a plugin directory, and offers no second install, which
would list BlindDrop's tools twice. Claude Code updates and removes that copy.
If both copies are installed, Settings says so.

## Add the deny rules

The hook covers tool calls. Permission rules cover the same paths one layer
lower, including `@`-references in a prompt, which no `PreToolUse` hook sees.
Paste this into `~/.claude/settings.json`:

```json
{
  "permissions": {
    "deny": [
      "Read(~/.config/blinddrop/**)",
      "Edit(~/.config/blinddrop/**)"
    ]
  }
}
```

The block lives here rather than in the plugin because a plugin's own
`settings.json` supports only the `agent` and `subagentStatusLine` keys; a
plugin cannot ship permission rules.

The guard denies `Read`, `Edit` and `Write` of a path under
`~/.config/blinddrop/`, and a `Bash` command that names such a path, even when
the command only mentions it as text, such as `grep -rn .config/blinddrop src`.
It denies nothing else: `.env` templates, certificates and other project files
are ordinary work, and the skill tells agents never to read a credential.

## What the guard covers in each host

Hook formats differ by host, and so does what the guard sees:

| Host | Guarded tools |
|---|---|
| Claude Code | `Read`, `Edit`, `Write`, `Bash` |
| Codex | Shell commands, which Codex passes as `Bash`. File edits arrive as `apply_patch`, which the guard does not check |
| Gemini CLI | `read_file`, `write_file`, `replace`, `run_shell_command`, on its `BeforeTool` event |
| Grok Build | None installed by BlindDrop (Grok Build 3.33.23 supports local plugin hooks, mapping `Bash` to `Shell`, but the guard and runtime hook payloads have not been verified in a signed-in Grok Build session) |

## Other agent apps

For an agent app that runs local stdio MCP servers and that Settings does not
manage, **Settings → Sessions** shows BlindDrop's MCP server entry to copy. It
is the same server the app installs everywhere else, run with the app's
bundled runtime:

```json
{
  "mcpServers": {
    "blinddrop": {
      "command": "/Applications/BlindDrop.app/Contents/MacOS/BlindDrop",
      "args": [
        "/Applications/BlindDrop.app/Contents/Resources/app.asar/node_modules/blinddrop/dist/cli.js",
        "agent"
      ],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

Copy it from Settings rather than from here: Settings gives the paths of the
app you are running. Add it where the agent app keeps MCP servers:

| Agent app | Where | Key | Verified |
|---|---|---|---|
| VS Code | Command Palette → **MCP: Open User Configuration** (`~/Library/Application Support/Code/User/mcp.json`), or `code --add-mcp '<json>'` (pass the inner server object with `"name": "blinddrop"`, without the `mcpServers` wrapper) | `servers`: put the `blinddrop` entry under `servers`, not `mcpServers` (`"type": "stdio"` is optional) | `code --add-mcp` and startup registration verified on VS Code 1.149.0; live chat turn requires GitHub Copilot sign-in |
| GitHub Copilot CLI (also auto-discovered by VS Code) | `~/.copilot/mcp-config.json` | `mcpServers`, with `"type": "stdio"` added | Auto-discovery verified on VS Code 1.149.0; live Copilot CLI / chat turn not run |
| Claude Desktop | **Settings → Developer → Edit Config**, which opens `~/Library/Application Support/Claude/claude_desktop_config.json`; then restart Claude Desktop | `mcpServers` | Config schema and startup parse verified on Claude Desktop 18.35363.0; MCP launch waits for account sign-in |
| Devin Desktop (formerly Windsurf) | `~/.config/devin/mcp_config.json` | `mcpServers` | Not verified |
| Kiro | `~/.kiro/settings/mcp.json` (do not use `kiro --add-mcp`, which writes `User/mcp.json` ignored by Kiro's agent) | `mcpServers` | Startup load and MCP handshake (`initialize`, `tools/list`, 4 tools) verified on Kiro 1.6.32; live model turn requires Kiro sign-in |
| Zed | `~/.config/zed/settings.json` (`zed: open settings file`) | `context_servers`: put the flat `blinddrop` entry (`command`, `args`, `env`) under it, not under `mcpServers` | Schema and config path verified in Zed 1.31.0 binary/source; live launch not run |

These apps get BlindDrop's tools and its MCP server instructions, including
the `run --app` command on macOS and Linux, but not the skill or the guard. Copying the skill
alone provides instructions, not an MCP connection. The skill uses only the six
portable Agent Skills frontmatter fields, so the folder installs anywhere that
reads the standard; in a copy, use the `run --app` command from BlindDrop's MCP
server instructions.

## What this does not do

Hooks and deny rules steer the model. They are not a security boundary. A
`PreToolUse` hook sees the tool calls Claude Code makes; it does not see, and
cannot stop, a process that reads the file by another route, and an agent
running without the host's permission checks is outside the assumed
restrictions.

The boundary BlindDrop does hold is the one in `SECURITY.md`: encrypted storage,
restrictive file permissions, owner operations separated from agent tools,
authorized credential use, and credentials kept out of the request, response,
error and logging paths, assuming the agent harness and operating system enforce
the configured host permissions and the destination service is trusted with the
credential it receives. This plugin adds guidance and friction on top of that
boundary; it does not widen it.
