import { constants as fsConstants } from "node:fs";
import {
  access,
  cp,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, posix, resolve, win32 } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);

const BUNDLED_VERSION = "0.8.0";
const MARKETPLACE = "blinddrop-desktop";
const PLUGIN = "blinddrop";
const SELECTOR = `${PLUGIN}@${MARKETPLACE}`;
const DESCRIPTION = "Use encrypted local credentials through BlindDrop without exposing them to agents.";
// The skill's `run --app` line for a plugin installed from a plugin directory,
// where Claude Code substitutes the plugin root; staging names the bundled runtime.
const RUN_APP_LINE = 'sh "${CLAUDE_PLUGIN_ROOT}/scripts/blinddrop.sh" run --app CONNECTION -- COMMAND';
// On Windows the skill's fenced `run --app` block becomes this sentence, and no
// guard hook is installed: neither has been run in the shells agent apps use there.
const RUN_APP_BLOCK = /```sh(\r?\n)(.*)\1```/gu;
const RUN_APP_UNAVAILABLE_ON_WINDOWS =
  "Running SDK and command-line programs through BlindDrop is not available on Windows yet.";
// The guard hook's command in the plugin's hooks.json; staging names the bundled runtime.
const GUARD_COMMAND = /\/scripts\/blinddrop\.sh" guard$/u;
// Gemini CLI's built-in tools the guard checks (its shell, read, write and edit tools).
const GEMINI_GUARDED_TOOLS = "^(run_shell_command|read_file|write_file|replace)$";
const COMMAND_TIMEOUT_MS = 30_000;
const COMMAND_MAX_BYTES = 1024 * 1024;
// The team host's MCP server, `agent --team`, which Settings → Team adds to
// each host found after joining and removes on Leave: the same entry
// `blinddrop-team member add` prints the `mcp add` commands for, with the
// bundled command. The record names the hosts this app added it to, so Leave
// removes exactly those; it sits in the integrations folder, which Restore
// Setup keeps as a runtime entry.
const TEAM_SERVER = `${PLUGIN}-team`;
const TEAM_RECORD = "team-servers.json";

/**
 * The hosts Settings manages, in display order. Claude Code and Codex take the
 * staged plugin through their plugin commands, Gemini CLI links the staged
 * extension, and Grok Build (formerly Cursor) gets a copy of the staged plugin
 * in `~/.cursor/plugins/local/`, the local plugin folder its editor and the
 * legacy Cursor CLI read.
 */
const HOSTS = {
  claude: {
    name: "Claude Code",
    binary: "claude",
    installed(args) {
      return Array.isArray(args) ? args : [];
    },
  },
  codex: {
    name: "Codex",
    binary: "codex",
    installed(value) {
      return Array.isArray(value?.installed) ? value.installed : [];
    },
  },
  grok: {
    name: "Grok Build",
  },
  gemini: {
    name: "Gemini CLI",
    binary: "gemini",
  },
};

const GUIDANCE = {
  claude: {
    unavailable: "Install Claude Code, then return here.",
    "not-installed":
      "Install BlindDrop for Claude Code to add its skill, guard hook, and authenticated MCP connection.",
    "update-available": "Update, then start a new Claude Code session or run /reload-plugins once.",
    current:
      "Start a new Claude Code session or run /reload-plugins once, and allow BlindDrop's tools when Claude Code asks.",
  },
  codex: {
    unavailable: "Install the Codex Mac app or local Codex CLI, then return here.",
    "not-installed":
      "Install BlindDrop for Codex to add its skill, guard hook, and authenticated MCP connection.",
    "update-available": "Update, then start a new Codex session and review the plugin if Codex asks.",
    current:
      "Start a new Codex session, then review the plugin and allow BlindDrop's tools if Codex asks.",
  },
  grok: {
    unavailable: "Install Grok Build's editor or the legacy Cursor CLI, then return here.",
    "not-installed":
      "Install BlindDrop for Grok Build's editor and the legacy Cursor CLI (not its terminal app) to add its skill and authenticated MCP connection; it gets no guard hook. On Enterprise, an admin must turn on Allow local plugin imports.",
    "update-available": "Update, then restart Grok Build or run Developer: Reload Window once.",
    current:
      "Restart Grok Build or run Developer: Reload Window once, and allow BlindDrop's tools when Grok Build asks. This covers its editor and the legacy Cursor CLI, not its terminal app, and adds no guard hook. On Enterprise, an admin must turn on Allow local plugin imports.",
  },
  gemini: {
    unavailable: "Install Gemini CLI, then return here.",
    "not-installed":
      "Install BlindDrop for Gemini CLI to add its skill, guard hook, and authenticated MCP connection.",
    "update-available": "Update, then start a new Gemini CLI session.",
    current: "Start a new Gemini CLI session, and allow BlindDrop's tools when Gemini CLI asks.",
  },
};

class HostFailure extends Error {}
// Claude Code's team server add failed after this app's own entry was removed: the host no longer has it.
class TeamServerRemoved extends HostFailure {}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function winCmdQuote(value) {
  if (typeof value !== "string" || /[\r\n\0"%!]/u.test(value)) {
    throw new HostFailure();
  }
  // Double trailing backslashes so a closing quote is never escaped in CommandLineToArgvW.
  return `"${value.replace(/(\\+)$/u, "$1$1")}"`;
}

/** The guard hook's command for macOS and Linux. */
export function bundledCommand(executablePath, scriptPath) {
  return (
    `/usr/bin/env ELECTRON_RUN_AS_NODE=1 ${shellQuote(executablePath)} ` +
    shellQuote(scriptPath)
  );
}

/** The skill's `run --app` line for macOS and Linux. */
export function bundledRunAppCommand(executablePath, scriptPath) {
  return (
    `ELECTRON_RUN_AS_NODE=1 ${shellQuote(executablePath)} ` +
    `${shellQuote(scriptPath)} run --app CONNECTION -- COMMAND`
  );
}

function envValue(environment, name, platform = process.platform) {
  if (platform !== "win32") return environment[name];
  const target = name.toUpperCase();
  for (const [key, value] of Object.entries(environment)) {
    if (key.toUpperCase() === target && typeof value === "string") return value;
  }
  return undefined;
}

function setEnvValue(environment, name, value, platform = process.platform) {
  if (platform === "win32") {
    const target = name.toUpperCase();
    for (const existing of Object.keys(environment)) {
      if (existing.toUpperCase() === target) delete environment[existing];
    }
  }
  environment[name] = value;
}

function executableNames(binary, platform = process.platform) {
  return platform === "win32"
    ? [`${binary}.exe`, `${binary}.cmd`, `${binary}.bat`]
    : [binary];
}

function binaryCandidates(binary, home, environment = {}, platform = process.platform) {
  const p = platform === "win32" ? win32 : posix;
  const fixed = [];
  if (platform === "darwin") {
    fixed.push(
      p.join(home, ".local", "bin", binary),
      `/opt/homebrew/bin/${binary}`,
      `/usr/local/bin/${binary}`,
    );
  } else if (platform === "linux") {
    fixed.push(
      p.join(home, ".local", "bin", binary),
      p.join(home, ".npm-global", "bin", binary),
      `/usr/local/bin/${binary}`,
      `/usr/bin/${binary}`,
    );
  } else if (platform === "win32") {
    const localAppData = envValue(environment, "LOCALAPPDATA", "win32") || p.join(home, "AppData", "Local");
    const appData = envValue(environment, "APPDATA", "win32") || p.join(home, "AppData", "Roaming");
    fixed.push(
      p.join(home, ".local", "bin", `${binary}.exe`),
      p.join(home, ".local", "bin", `${binary}.cmd`),
      p.join(appData, "npm", `${binary}.cmd`),
      p.join(appData, "npm", `${binary}.exe`),
      p.join(localAppData, "Programs", binary, `${binary}.exe`),
      p.join(localAppData, "Microsoft", "WinGet", "Links", `${binary}.exe`),
    );
  }
  const pathSep = platform === "win32" ? ";" : ":";
  const pathValue = String(envValue(environment, "PATH", platform) ?? "");
  const names = executableNames(binary, platform);
  const pathEntries = pathValue
    .split(pathSep)
    .map(dir => (platform === "win32" ? dir.trim().replace(/^"+|"+$/gu, "") : dir))
    .filter(Boolean)
    .flatMap(dir => names.map(name => p.join(dir, name)));
  return unique([...fixed, ...pathEntries]);
}

export function hostCandidates(host, home, environment = {}, platform = process.platform) {
  if (host === "grok") {
    const p = platform === "win32" ? win32 : posix;
    const extra = [];
    if (platform === "win32") {
      const localAppData = envValue(environment, "LOCALAPPDATA", "win32") || p.join(home, "AppData", "Local");
      extra.push(
        p.join(localAppData, "Programs", "Grok Build", "Grok Build.exe"),
        p.join(localAppData, "Programs", "cursor", "Cursor.exe"),
      );
    }
    return unique([
      ...extra,
      ...binaryCandidates("grok-build", home, environment, platform),
      ...binaryCandidates("cursor", home, environment, platform),
      ...binaryCandidates("cursor-agent", home, environment, platform),
    ]);
  }
  const binary = HOSTS[host]?.binary;
  if (!binary) return [];
  const p = platform === "win32" ? win32 : posix;
  const extra = [];
  if (platform === "darwin" && host === "codex") {
    extra.push(
      p.join(home, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex"),
      p.join(home, "Applications", "Codex.app", "Contents", "Resources", "codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex"),
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
      "/Applications/Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    );
  }
  return unique([...extra, ...binaryCandidates(binary, home, environment, platform)]);
}

function unique(values) {
  return [...new Set(values.filter(value => typeof value === "string" && value !== ""))];
}

async function executable(path, platform = process.platform) {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function directory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function normalizedPath(path) {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

async function samePath(left, right, platform = process.platform) {
  const [a, b] = await Promise.all([normalizedPath(left), normalizedPath(right)]);
  return platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new HostFailure();
  }
}

function writeJson(path, value) {
  return writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

/**
 * Moves `temporary` to `target`, replacing any existing `target` through
 * `previous` so a failed move puts the old one back.
 */
async function publish(temporary, target, previous) {
  let movedPrevious = false;
  try {
    await rename(target, previous);
    movedPrevious = true;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  try {
    await rename(temporary, target);
  } catch (error) {
    if (movedPrevious) await rename(previous, target).catch(() => {});
    throw error;
  }
  if (movedPrevious) await rm(previous, { recursive: true, force: true });
}

function pluginVersion(host, entry) {
  if (host === "claude") {
    return entry?.id === SELECTOR && typeof entry.version === "string" ? entry.version : null;
  }
  return entry?.pluginId === SELECTOR && typeof entry.version === "string" ? entry.version : null;
}

/** This app's plugin version in a Claude Code or Codex `plugin list` listing, or null. */
function listedVersion(host, listing) {
  for (const entry of HOSTS[host].installed(listing)) {
    const version = pluginVersion(host, entry);
    if (version !== null) return version;
  }
  return null;
}

/** BlindDrop's enabled plugins in a `claude plugin list --json` listing, from any marketplace. */
function claudeCopies(listing) {
  return HOSTS.claude.installed(listing).flatMap(entry => {
    const [name, marketplace] = typeof entry?.id === "string" ? entry.id.split("@") : [];
    return name === PLUGIN && entry.enabled !== false && typeof marketplace === "string"
      ? [{ marketplace, version: typeof entry.version === "string" ? entry.version : null }]
      : [];
  });
}

/** Settings text for Claude Code when BlindDrop is also, or only, installed there from another marketplace. */
function elsewhereGuidance(elsewhere, configured) {
  return configured
    ? `BlindDrop is also installed in Claude Code from ${elsewhere.marketplace}, so its tools are listed twice: remove one copy.`
    : `BlindDrop is installed in Claude Code from ${elsewhere.marketplace}. Claude Code updates and removes that copy.`;
}

/**
 * Added to Grok Build's guidance while BlindDrop is installed for Claude Code.
 * With Include Third-Party Plugins, Skills, and Other Configs on (the default),
 * Grok Build 3.33.23 was seen to start only Claude Code's copy when both copies
 * were installed: one version observed, not a guarantee.
 */
const GROK_WITH_CLAUDE =
  "While its Include Third-Party Plugins, Skills, and Other Configs setting is on (the default), Grok Build can use BlindDrop from the Claude Code integration, so a separate Grok Build install is needed only if you turn that setting off or remove the Claude Code integration. With both copies installed, Grok Build 3.33.23 was seen to start only Claude Code's copy.";

function unavailableGuidance(host, platform = process.platform) {
  if (host === "codex" && platform !== "darwin") {
    return "Install the local Codex CLI, then return here.";
  }
  return GUIDANCE[host].unavailable;
}

function unavailableStatus(host, available = false, message, platform = process.platform) {
  return {
    host,
    name: HOSTS[host].name,
    hostAvailable: available,
    configured: false,
    installedVersion: null,
    bundledVersion: BUNDLED_VERSION,
    updateAvailable: false,
    state: "unavailable",
    actions: { install: false, update: false, remove: false },
    connected: null,
    activation: "new-session",
    trustRequired: false,
    guidance: message ?? unavailableGuidance(host, platform),
  };
}

/**
 * App-owned installation of BlindDrop's plugin in each host. Claude Code,
 * Codex and Gemini CLI are changed only through their own commands; Grok
 * Build's local plugin is a folder this app owns. No host settings file is
 * parsed or rewritten here.
 */
export class IntegrationManager {
  constructor({
    configDir,
    pluginRoot,
    executablePath,
    agentScript,
    homeDir = homedir(),
    environment = process.env,
    binaryOverrides = {},
    platform = process.platform,
  }) {
    this.configDir = configDir;
    this.pluginRoot = pluginRoot;
    this.executablePath = executablePath;
    this.agentScript = agentScript;
    this.homeDir = homeDir;
    this.platform = platform;
    this.environment = { ...environment };
    setEnvValue(this.environment, "HOME", homeDir, platform);
    if (platform === "win32") setEnvValue(this.environment, "USERPROFILE", homeDir, platform);
    this.binaryOverrides = binaryOverrides;
    this.marketplaceRoot = join(configDir, "integrations", MARKETPLACE);
    this.publishedPlugin = join(this.marketplaceRoot, "plugins", PLUGIN);
    this.geminiExtension = join(this.marketplaceRoot, "gemini");
    this.grokSource = join(this.marketplaceRoot, "grok", PLUGIN);
    this.grokPlugins = join(homeDir, ".cursor", "plugins");
    this.grokPlugin = join(this.grokPlugins, "local", PLUGIN);
    this.grokTeamPlugin = join(this.grokPlugins, "local", TEAM_SERVER);
    this.teamRecord = join(configDir, "integrations", TEAM_RECORD);
    this.refreshFailures = new Set();
  }

  /** The MCP server entry every integration runs: the bundled runtime's stdio server. */
  server() {
    return {
      command: this.executablePath,
      args: [this.agentScript, "agent"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    };
  }

  /**
   * The host's CLI, or for Grok Build its `~/.cursor` folder, macOS app bundle,
   * or `grok-build`/`cursor` executable. Grok Build's editor and legacy Cursor
   * CLI read `~/.cursor/plugins/local`; Grok Build's terminal app (`grok`) reads
   * `.grok/plugins` and `~/.grok/plugins` instead and is not set up here.
   * Null when the host is not installed.
   */
  async findHost(host) {
    if (host === "grok") {
      if (Object.hasOwn(this.binaryOverrides, "grok")) {
        const override = this.binaryOverrides.grok;
        if (!override) return null;
        if ((await directory(override)) || (await executable(override, this.platform))) return override;
        return null;
      }
      const folder = join(this.homeDir, ".cursor");
      if (await directory(folder)) return folder;
      if (this.platform === "darwin") {
        for (const bundle of [
          join(this.homeDir, "Applications", "Grok Build.app"),
          "/Applications/Grok Build.app",
          join(this.homeDir, "Applications", "Cursor.app"),
          "/Applications/Cursor.app",
        ]) {
          if (await directory(bundle)) return bundle;
        }
      }
      for (const candidate of hostCandidates("grok", this.homeDir, this.environment, this.platform)) {
        if (await executable(candidate, this.platform)) return candidate;
      }
      return null;
    }
    const override = this.binaryOverrides[host];
    const candidates = unique([
      override,
      ...hostCandidates(host, this.homeDir, this.environment, this.platform),
    ]);
    for (const candidate of candidates) {
      if (await executable(candidate, this.platform)) return candidate;
    }
    return null;
  }

  async run(binary, args, cwd) {
    const pathSep = this.platform === "win32" ? ";" : delimiter;
    const binaryDir = (this.platform === "win32" ? win32 : posix).dirname(binary);
    const currentPath = envValue(this.environment, "PATH", this.platform);
    const runEnv = { ...this.environment };
    setEnvValue(runEnv, "PATH", [binaryDir, currentPath].filter(Boolean).join(pathSep), this.platform);
    const options = {
      cwd,
      // A CLI written for Node, such as Gemini CLI, finds `node` beside itself;
      // a GUI-launched app often does not have that folder on its PATH.
      env: runEnv,
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: COMMAND_MAX_BYTES,
      windowsHide: true,
    };
    try {
      // Node >=20.12 refuses direct execFile on .cmd/.bat shims on Windows (CVE-2024-27980).
      if (this.platform === "win32" && /\.(cmd|bat)$/iu.test(binary)) {
        const comSpec = envValue(this.environment, "ComSpec", "win32") || "cmd.exe";
        const commandLine = [winCmdQuote(binary), ...args.map(winCmdQuote)].join(" ");
        return await execFileAsync(comSpec, ["/d", "/s", "/c", `"${commandLine}"`], {
          ...options,
          windowsVerbatimArguments: true,
        });
      }
      return await execFileAsync(binary, args, options);
    } catch {
      throw new HostFailure();
    }
  }

  async stage() {
    const parent = join(this.configDir, "integrations");
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const suffix = `${process.pid}-${Date.now()}`;
    const temporary = `${this.marketplaceRoot}.next-${suffix}`;
    const previous = `${this.marketplaceRoot}.previous-${suffix}`;
    await rm(temporary, { recursive: true, force: true });
    try {
      return await this.stageInto(temporary, previous);
    } catch (error) {
      // A failed stage deletes its staging copy, which a retried refresh would otherwise repeat.
      await rm(temporary, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  /** Builds the staged marketplace in `temporary` and publishes it. */
  async stageInto(temporary, previous) {
    await cp(this.pluginRoot, join(temporary, "plugins", PLUGIN), { recursive: true });

    const stagedPlugin = join(temporary, "plugins", PLUGIN);
    // Windows gets no guard hook (RUN_APP_UNAVAILABLE_ON_WINDOWS above).
    const windows = this.platform === "win32";
    // Both host catalogues keep this app-owned marketplace path. Write the
    // stable post-rename path, which both hosts can run without a plugin-root
    // environment variable.
    const guardCommand = windows
      ? null
      : bundledCommand(this.executablePath, join(this.publishedPlugin, "scripts", "guard.mjs"));
    const mcpPath = join(stagedPlugin, ".mcp.json");
    const mcp = parseJson(await readFile(mcpPath, "utf8"));
    const server = mcp?.mcpServers?.[PLUGIN];
    if (server === null || typeof server !== "object") throw new HostFailure();
    // The host launches the bundled runtime's stdio server with the app's own
    // executable, so the configuration holds no URL, port or credential.
    mcp.mcpServers[PLUGIN] = { type: "stdio", ...this.server() };
    await writeJson(mcpPath, mcp);

    if (windows) {
      await rm(join(stagedPlugin, "hooks"), { recursive: true, force: true });
    } else {
      const hooksPath = join(stagedPlugin, "hooks", "hooks.json");
      const hooks = parseJson(await readFile(hooksPath, "utf8"));
      for (const entries of Object.values(hooks?.hooks ?? {})) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          for (const hook of Array.isArray(entry?.hooks) ? entry.hooks : []) {
            if (typeof hook?.command !== "string") continue;
            if (GUARD_COMMAND.test(hook.command)) hook.command = guardCommand;
          }
        }
      }
      await writeJson(hooksPath, hooks);
    }

    // App-only installs have no CLI on PATH: name the bundled runtime instead.
    const skillPath = join(stagedPlugin, "skills", PLUGIN, "SKILL.md");
    const skill = await readFile(skillPath, "utf8");
    if (!skill.includes(RUN_APP_LINE)) throw new HostFailure();
    if (windows) {
      const staged = skill.replace(RUN_APP_BLOCK, (block, _eol, line) =>
        line === RUN_APP_LINE ? RUN_APP_UNAVAILABLE_ON_WINDOWS : block);
      if (staged.includes(RUN_APP_LINE)) throw new HostFailure();
      await writeFile(skillPath, staged);
    } else {
      const bundledRunLine = bundledRunAppCommand(this.executablePath, this.agentScript);
      await writeFile(skillPath, skill.replaceAll(RUN_APP_LINE, () => bundledRunLine));
    }

    const pluginEntry = {
      name: PLUGIN,
      source: `./plugins/${PLUGIN}`,
      description: DESCRIPTION,
      version: BUNDLED_VERSION,
    };
    await mkdir(join(temporary, ".claude-plugin"), { recursive: true, mode: 0o700 });
    await writeJson(join(temporary, ".claude-plugin", "marketplace.json"), {
      name: MARKETPLACE,
      owner: { name: "IluvatarLabs" },
      plugins: [pluginEntry],
    });
    await mkdir(join(temporary, ".agents", "plugins"), { recursive: true, mode: 0o700 });
    await writeJson(join(temporary, ".agents", "plugins", "marketplace.json"), {
      name: MARKETPLACE,
      plugins: [pluginEntry],
    });

    // Gemini CLI links this extension: its MCP server, the staged skill, and
    // (except on Windows) the guard on Gemini CLI's BeforeTool event.
    const gemini = join(temporary, "gemini");
    await mkdir(windows ? gemini : join(gemini, "hooks"), { recursive: true, mode: 0o700 });
    await cp(join(stagedPlugin, "skills"), join(gemini, "skills"), { recursive: true });
    await writeJson(join(gemini, "gemini-extension.json"), {
      name: PLUGIN,
      version: BUNDLED_VERSION,
      mcpServers: { [PLUGIN]: this.server() },
    });
    if (!windows) {
      await writeJson(join(gemini, "hooks", "hooks.json"), {
        hooks: {
          BeforeTool: [
            {
              matcher: GEMINI_GUARDED_TOOLS,
              hooks: [{ type: "command", command: guardCommand }],
            },
          ],
        },
      });
    }

    // Grok Build copies this local plugin: the staged plugin with a Grok Build
    // manifest and without hooks. Grok Build 3.33.23 loads hooks/hooks.json from
    // local plugins (mapping Bash to Shell), so hooks stay omitted until
    // guard.mjs handles Cursor's Shell tool name and runtime hook payloads are
    // verified in a signed-in session.
    const grok = join(temporary, "grok", PLUGIN);
    await cp(stagedPlugin, grok, { recursive: true });
    await rm(join(grok, "hooks"), { recursive: true, force: true });
    await mkdir(join(grok, ".cursor-plugin"), { recursive: true, mode: 0o700 });
    await writeJson(join(grok, ".cursor-plugin", "plugin.json"), {
      name: PLUGIN,
      displayName: "BlindDrop",
      version: BUNDLED_VERSION,
      description: DESCRIPTION,
      skills: "./skills/",
      mcpServers: "./.mcp.json",
    });

    await publish(temporary, this.marketplaceRoot, previous);
    return this.marketplaceRoot;
  }

  /**
   * Runs Gemini CLI from this app's integrations folder: Gemini CLI scans its
   * working folder, and an app opened from the Finder works in `/`. Returns
   * everything it printed; Gemini CLI 0.36.0 prints even its JSON on stderr.
   */
  async gemini(binary, args) {
    const cwd = join(this.configDir, "integrations");
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    const { stdout, stderr } = await this.run(binary, args, cwd);
    return `${stdout}\n${stderr}`;
  }

  /** Gemini CLI's listing entry for an extension named as BlindDrop's, or undefined. */
  async geminiEntry(binary) {
    const output = await this.gemini(binary, ["extensions", "list", "--output-format", "json"]);
    // The listing is the last thing printed, after any warnings: from its opening line on.
    const lines = output.trimEnd().split("\n");
    const start = lines.findIndex(line => line === "[" || line === "[]");
    if (start === -1) throw new HostFailure();
    const value = parseJson(lines.slice(start).join("\n"));
    return (Array.isArray(value) ? value : []).find(entry => entry?.name === PLUGIN);
  }

  /** Whether a listing entry is this app's extension: a link to the folder it stages. */
  async ownsGeminiEntry(entry) {
    const source = entry?.installMetadata?.source;
    return (
      entry?.installMetadata?.type === "link" &&
      typeof source === "string" &&
      (await samePath(source, this.geminiExtension, this.platform))
    );
  }

  /** The version of the integration this app installed in the host, or null. */
  async installedVersion(host, location) {
    if (host === "grok") {
      // A folder of that name without this app's manifest is not this app's to replace.
      if (!(await directory(this.grokPlugin))) return null;
      let text;
      try {
        text = await readFile(join(this.grokPlugin, ".cursor-plugin", "plugin.json"), "utf8");
      } catch {
        throw new HostFailure();
      }
      const manifest = parseJson(text);
      if (manifest?.name !== PLUGIN || typeof manifest.version !== "string") throw new HostFailure();
      return manifest.version;
    }
    if (host === "gemini") {
      const entry = await this.geminiEntry(location);
      if (entry === undefined) return null;
      // An extension of that name that is not this app's link is not this
      // app's to show, update or remove, as for Grok Build's folder above.
      if (!(await this.ownsGeminiEntry(entry)) || typeof entry.version !== "string") throw new HostFailure();
      return entry.version;
    }
    // An unscoped Codex `plugin list` re-syncs its remote plugin catalog when the
    // cache is stale (36 s measured); listing only BlindDrop's marketplace never does.
    const args = host === "codex"
      ? ["plugin", "list", "--marketplace", MARKETPLACE, "--json"]
      : ["plugin", "list", "--json"];
    const { stdout } = await this.run(location, args);
    return listedVersion(host, parseJson(stdout));
  }

  /**
   * The installed version, and for Claude Code a BlindDrop copy from another
   * marketplace, such as a plugin directory, which this app did not install.
   */
  async readInstall(host, location) {
    if (host === "claude") {
      const { stdout } = await this.run(location, ["plugin", "list", "--json"]);
      const listing = parseJson(stdout);
      const elsewhere = claudeCopies(listing).find(copy => copy.marketplace !== MARKETPLACE);
      return { installedVersion: listedVersion(host, listing), elsewhere: elsewhere ?? null };
    }
    return { installedVersion: await this.installedVersion(host, location), elsewhere: null };
  }

  /** Whether BlindDrop is installed and enabled in Claude Code, from any marketplace; false when unreadable. */
  async inClaudeCode() {
    const claude = await this.findHost("claude");
    if (claude === null) return false;
    try {
      const { stdout } = await this.run(claude, ["plugin", "list", "--json"]);
      return claudeCopies(parseJson(stdout)).length > 0;
    } catch {
      return false;
    }
  }

  async marketplaceEntries(host, binary) {
    const { stdout } = await this.run(binary, ["plugin", "marketplace", "list", "--json"]);
    const value = parseJson(stdout);
    return host === "claude"
      ? (Array.isArray(value) ? value : [])
      : (Array.isArray(value?.marketplaces) ? value.marketplaces : []);
  }

  marketplacePath(host, entry) {
    if (host === "claude") return entry?.path ?? entry?.installLocation ?? null;
    return entry?.root ?? entry?.marketplaceSource?.source ?? null;
  }

  async ensureMarketplace(host, binary) {
    const entries = await this.marketplaceEntries(host, binary);
    const current = entries.find(entry => entry?.name === MARKETPLACE);
    if (current !== undefined) {
      const currentPath = this.marketplacePath(host, current);
      if (typeof currentPath !== "string") throw new HostFailure();
      if (!(await samePath(currentPath, this.marketplaceRoot, this.platform))) throw new HostFailure();
      return false;
    }
    await this.run(binary, ["plugin", "marketplace", "add", this.marketplaceRoot]);
    return true;
  }

  async removeMarketplace(host, binary) {
    try {
      const entries = await this.marketplaceEntries(host, binary);
      const current = entries.find(entry => entry?.name === MARKETPLACE);
      if (current === undefined) return;
      const currentPath = this.marketplacePath(host, current);
      if (typeof currentPath !== "string") return;
      if (!(await samePath(currentPath, this.marketplaceRoot, this.platform))) return;
      await this.run(binary, ["plugin", "marketplace", "remove", MARKETPLACE, "--json"]);
    } catch {
      // The integration itself is already gone. A stale app-owned catalogue is
      // harmless and can be removed on the next explicit remove action.
    }
  }

  async status(host) {
    const location = await this.findHost(host);
    if (location === null) return unavailableStatus(host, false, undefined, this.platform);
    let installedVersion;
    let elsewhere;
    try {
      ({ installedVersion, elsewhere } = await this.readInstall(host, location));
    } catch {
      return unavailableStatus(
        host,
        true,
        `BlindDrop could not read ${HOSTS[host].name} integration status.`,
        this.platform,
      );
    }
    const configured = installedVersion !== null;
    if (!configured && elsewhere !== null) {
      // Claude Code already has BlindDrop from another marketplace; a second copy would list its tools twice.
      return {
        ...unavailableStatus(host, true, elsewhereGuidance(elsewhere, false), this.platform),
        configured: true,
        installedVersion: elsewhere.version,
        state: "current",
      };
    }
    const updateAvailable =
      configured &&
      (installedVersion !== BUNDLED_VERSION || this.refreshFailures.has(host));
    const state = configured ? (updateAvailable ? "update-available" : "current") : "not-installed";
    // Windows gets no guard hook (stageInto).
    let guidance = this.platform === "win32" && state === "not-installed" && host !== "grok"
      ? `Install BlindDrop for ${HOSTS[host].name} to add its skill and authenticated MCP connection; on Windows it gets no guard hook yet.`
      : GUIDANCE[host][state];
    if (configured && elsewhere !== null) guidance += ` ${elsewhereGuidance(elsewhere, true)}`;
    // Grok Build's row reports only this app's copy; Claude Code's integration only adds a note.
    if (host === "grok" && (await this.inClaudeCode())) guidance += ` ${GROK_WITH_CLAUDE}`;
    return {
      host,
      name: HOSTS[host].name,
      hostAvailable: true,
      configured,
      installedVersion,
      bundledVersion: BUNDLED_VERSION,
      updateAvailable,
      state,
      actions: {
        install: !configured,
        // Update is always available for a configured host. Besides a version
        // change, it repairs a moved or replaced app through the host's own
        // supported update command, as the launch refresh does.
        update: configured,
        remove: configured,
      },
      connected: null,
      activation: "new-session",
      trustRequired: host === "codex" && configured,
      guidance,
    };
  }

  async getIntegrations() {
    const ids = Object.keys(HOSTS);
    const statuses = await Promise.all(ids.map(host => this.status(host)));
    return {
      bundledVersion: BUNDLED_VERSION,
      hosts: ids.map(id => ({ id, name: HOSTS[id].name })),
      ...Object.fromEntries(ids.map((id, index) => [id, statuses[index]])),
      // For agent apps Settings does not manage: the same stdio server, to copy.
      manual: { name: PLUGIN, ...this.server() },
    };
  }

  /** Copies the staged Grok Build plugin into Grok Build's local plugin folder. */
  async copyGrokPlugin() {
    await mkdir(dirname(this.grokPlugin), { recursive: true });
    const suffix = `${process.pid}-${Date.now()}`;
    // Beside `local/`, not in it, so Grok Build never loads a partial copy.
    const temporary = join(this.grokPlugins, `.${PLUGIN}-next-${suffix}`);
    const previous = join(this.grokPlugins, `.${PLUGIN}-previous-${suffix}`);
    try {
      await cp(this.grokSource, temporary, { recursive: true });
      await publish(temporary, this.grokPlugin, previous);
    } catch {
      await rm(temporary, { recursive: true, force: true }).catch(() => {});
      throw new HostFailure();
    }
  }

  async installOrUpdate(host, location, action) {
    await this.stage();
    if (host === "grok") {
      await this.copyGrokPlugin();
      return;
    }
    if (host === "gemini") {
      // The linked extension is the staged folder, so staging has updated it.
      if (action === "install") {
        await this.gemini(location, ["extensions", "link", this.geminiExtension, "--consent"]);
      }
      if (!(await this.ownsGeminiEntry(await this.geminiEntry(location)))) throw new HostFailure();
      return;
    }
    const addedMarketplace = await this.ensureMarketplace(host, location);
    try {
      if (host === "claude") {
        if (action === "update") {
          await this.run(location, ["plugin", "marketplace", "update", MARKETPLACE]);
          await this.run(location, ["plugin", "update", SELECTOR, "--scope", "user", "--json"]);
        } else {
          await this.run(location, ["plugin", "install", SELECTOR, "--scope", "user", "--json"]);
        }
      } else {
        await this.run(location, ["plugin", "add", SELECTOR, "--json"]);
      }
    } catch (error) {
      if (addedMarketplace) await this.removeMarketplace(host, location);
      throw error;
    }
  }

  async remove(host, location) {
    if (host === "grok") {
      // `installedVersion` has read this app's manifest in the folder.
      await rm(this.grokPlugin, { recursive: true, force: true });
      return;
    }
    if (host === "gemini") {
      // `installedVersion` has found this app's link under that name, which
      // Gemini CLI keeps unique.
      await this.gemini(location, ["extensions", "uninstall", PLUGIN]);
      return;
    }
    if (host === "claude") {
      await this.run(location, ["plugin", "uninstall", SELECTOR, "--scope", "user", "--json"]);
    } else {
      await this.run(location, ["plugin", "remove", SELECTOR, "--json"]);
    }
    await this.removeMarketplace(host, location);
  }

  async manageIntegration(input) {
    const host = input?.host;
    const action = input?.action;
    if (!Object.hasOwn(HOSTS, host) || !["install", "update", "remove"].includes(action)) {
      return {
        ok: false,
        changed: false,
        status: unavailableStatus(Object.hasOwn(HOSTS, host) ? host : "claude", false, undefined, this.platform),
        error: { code: "INVALID_REQUEST", message: "Choose a supported integration action." },
      };
    }
    const location = await this.findHost(host);
    if (location === null) {
      return {
        ok: false,
        changed: false,
        status: unavailableStatus(host, false, undefined, this.platform),
        error: { code: "HOST_NOT_FOUND", message: `${HOSTS[host].name} is not installed.` },
      };
    }
    const before = await this.status(host);
    if (before.actions[action] !== true) {
      return {
        ok: false,
        changed: false,
        status: before,
        error: { code: "INVALID_REQUEST", message: "That integration action is not available." },
      };
    }
    try {
      if (action === "remove") await this.remove(host, location);
      else await this.installOrUpdate(host, location, action);
      this.refreshFailures.delete(host);
      return { ok: true, changed: true, status: await this.status(host) };
    } catch {
      if (action === "update") this.refreshFailures.add(host);
      return {
        ok: false,
        changed: false,
        status: await this.status(host),
        error: {
          code: "HOST_COMMAND_FAILED",
          message: `${HOSTS[host].name} could not ${action} the BlindDrop integration.`,
        },
      };
    }
  }

  /** A host's display name. */
  hostName(host) {
    return HOSTS[host]?.name ?? host;
  }

  /** The name the team server has in every host. */
  get teamServerName() {
    return TEAM_SERVER;
  }

  /** The team host's MCP server entry: the bundled runtime's `agent --team`. */
  teamServer() {
    const server = this.server();
    return { ...server, args: [...server.args, "--team"] };
  }

  /** The hosts this app added the team server to, in display order; a damaged record fails loudly. */
  async readTeamRecord() {
    let text;
    try {
      text = await readFile(this.teamRecord, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw new HostFailure();
    }
    const hosts = parseJson(text)?.hosts;
    if (!Array.isArray(hosts) || hosts.some(host => typeof host !== "string" || !Object.hasOwn(HOSTS, host))) {
      throw new HostFailure();
    }
    return Object.keys(HOSTS).filter(host => hosts.includes(host));
  }

  async writeTeamRecord(hosts) {
    if (hosts.size === 0) {
      await rm(this.teamRecord, { force: true });
      return;
    }
    await mkdir(dirname(this.teamRecord), { recursive: true, mode: 0o700 });
    const temporary = `${this.teamRecord}.next-${process.pid}-${Date.now()}`;
    await writeJson(temporary, { hosts: Object.keys(HOSTS).filter(host => hosts.has(host)) });
    await rename(temporary, this.teamRecord);
  }

  /** The command that removes the team server from `host` by hand, for Settings to show when the app could not. */
  teamRemoveCommand(host) {
    if (host === "claude") return `claude mcp remove --scope user ${TEAM_SERVER}`;
    if (host === "codex") return `codex mcp remove ${TEAM_SERVER}`;
    if (host === "gemini") return `gemini mcp remove --scope user ${TEAM_SERVER}`;
    return `rm -r ~/.cursor/plugins/local/${TEAM_SERVER}`;
  }

  /**
   * Grok Build's local plugin for the team server, beside BlindDrop's own: a
   * manifest and its `.mcp.json`, published as `copyGrokPlugin` publishes.
   */
  async writeGrokTeamPlugin() {
    await mkdir(dirname(this.grokTeamPlugin), { recursive: true });
    const suffix = `${process.pid}-${Date.now()}`;
    const temporary = join(this.grokPlugins, `.${TEAM_SERVER}-next-${suffix}`);
    const previous = join(this.grokPlugins, `.${TEAM_SERVER}-previous-${suffix}`);
    try {
      await mkdir(join(temporary, ".cursor-plugin"), { recursive: true, mode: 0o700 });
      await writeJson(join(temporary, ".cursor-plugin", "plugin.json"), {
        name: TEAM_SERVER,
        displayName: "BlindDrop Team",
        version: BUNDLED_VERSION,
        description: "Use your team's credentials through its BlindDrop team host without exposing them to agents.",
        mcpServers: "./.mcp.json",
      });
      await writeJson(join(temporary, ".mcp.json"), {
        mcpServers: { [TEAM_SERVER]: { type: "stdio", ...this.teamServer() } },
      });
      await publish(temporary, this.grokTeamPlugin, previous);
    } catch {
      await rm(temporary, { recursive: true, force: true }).catch(() => {});
      throw new HostFailure();
    }
  }

  /**
   * One host's team server, through its own `mcp add` (Grok Build: its local
   * plugin folder). `replace` means the record names the host, so the entry
   * is this app's. An entry of that name the record does not cover is refused:
   * Claude Code refuses it itself (so this app's own entry is removed before
   * it is added again); Codex would replace it, so `codex mcp get` checks
   * first; a Grok Build folder must hold the team server's manifest. Gemini
   * CLI replaces it unchecked: its `mcp list` printed nothing for existing
   * entries when tested.
   */
  async addTeamServer(host, location, replace) {
    const { command, args, env } = this.teamServer();
    const variables = Object.entries(env).map(([name, value]) => `${name}=${value}`);
    if (host === "claude") {
      const removed = replace &&
        (await this.run(location, ["mcp", "remove", "--scope", "user", TEAM_SERVER]).then(() => true, () => false));
      try {
        await this.run(location, [
          "mcp", "add", "--scope", "user", TEAM_SERVER, ...variables.flatMap(variable => ["-e", variable]),
          "--", command, ...args,
        ]);
      } catch (error) {
        throw removed ? new TeamServerRemoved() : error;
      }
    } else if (host === "codex") {
      // `codex mcp get` exits 0 only when Codex has an entry of that name.
      if (!replace && (await this.run(location, ["mcp", "get", TEAM_SERVER, "--json"]).then(() => true, () => false))) {
        throw new HostFailure();
      }
      await this.run(location, [
        "mcp", "add", TEAM_SERVER, ...variables.flatMap(variable => ["--env", variable]), "--", command, ...args,
      ]);
    } else if (host === "gemini") {
      await this.gemini(location, [
        "mcp", "add", "--scope", "user", ...variables.flatMap(variable => ["-e", variable]), TEAM_SERVER,
        command, ...args,
      ]);
    } else {
      // A folder of that name without the team server's manifest is not this app's to replace.
      if (!replace && (await lstat(this.grokTeamPlugin).then(() => true, error => error?.code !== "ENOENT"))) {
        const manifest = await readFile(join(this.grokTeamPlugin, ".cursor-plugin", "plugin.json"), "utf8")
          .then(parseJson)
          .catch(() => null);
        if (manifest?.name !== TEAM_SERVER) throw new HostFailure();
      }
      await this.writeGrokTeamPlugin();
    }
  }

  async removeTeamServer(host, location) {
    if (host === "grok") await rm(this.grokTeamPlugin, { recursive: true, force: true });
    else if (host === "claude") await this.run(location, ["mcp", "remove", "--scope", "user", TEAM_SERVER]);
    else if (host === "codex") await this.run(location, ["mcp", "remove", TEAM_SERVER]);
    else await this.gemini(location, ["mcp", "remove", "--scope", "user", TEAM_SERVER]);
  }

  /**
   * Settings → Team, after the invite is saved, and its Add button: the team
   * server in every host found. A host already in the record gets this app's
   * entry again, naming this copy of the app. Returns the hosts it could not
   * be added to; a host in the record stays there, so Leave still tries it,
   * unless its entry was removed and could not be added again.
   */
  async addTeamServers() {
    const recorded = new Set(await this.readTeamRecord());
    const failed = [];
    for (const host of Object.keys(HOSTS)) {
      const location = await this.findHost(host);
      if (location === null) continue;
      try {
        await this.addTeamServer(host, location, recorded.has(host));
        recorded.add(host);
        await this.writeTeamRecord(recorded);
      } catch (error) {
        failed.push(host);
        if (error instanceof TeamServerRemoved) {
          recorded.delete(host);
          await this.writeTeamRecord(recorded);
        }
      }
    }
    return failed;
  }

  /**
   * Settings → Team's Leave: the team server out of each host in the record,
   * which is all this app added. A host no longer found is dropped (nothing
   * can remove it there); a host whose removal failed stays in the record, so
   * a later join replaces its entry. Returns the hosts that failed.
   */
  async removeTeamServers() {
    const recorded = new Set(await this.readTeamRecord());
    const failed = [];
    for (const host of [...recorded]) {
      try {
        const location = host === "grok" ? null : await this.findHost(host);
        if (host === "grok" || location !== null) await this.removeTeamServer(host, location);
        recorded.delete(host);
      } catch {
        failed.push(host);
      }
      await this.writeTeamRecord(recorded);
    }
    return failed;
  }

  /** Settings → Team's view: the hosts with this app's team server, and the hosts found without it. */
  async teamServers() {
    const recorded = await this.readTeamRecord();
    const missing = [];
    for (const host of Object.keys(HOSTS)) {
      if (!recorded.includes(host) && (await this.findHost(host)) !== null) missing.push(host);
    }
    const named = host => ({ id: host, name: HOSTS[host].name });
    return { added: recorded.map(named), missing: missing.map(named) };
  }

  /**
   * Run Update for every host that already has the integration installed, so
   * a moved, replaced or upgraded app keeps working. Called at app launch with
   * no argument, then with the hosts it returned until it returns none. A
   * returned host that Settings has since updated or removed is no longer
   * marked failed, so the retry skips it. A failure of a host whose CLI was
   * found logs the host and the failed step, never command output; Settings then
   * shows Update available when it can read the installed version.
   *
   * @param {string[]} [retry] Hosts returned by the previous call.
   * @returns {Promise<string[]>} Hosts whose CLI was found but whose refresh failed.
   */
  async refresh(retry) {
    const hosts = retry === undefined
      ? Object.keys(HOSTS)
      : retry.filter(host => this.refreshFailures.has(host));
    const failed = [];
    for (const host of hosts) {
      let step = "finding the host";
      try {
        const location = await this.findHost(host);
        if (location === null) throw new HostFailure();
        step = "reading the installed version";
        if ((await this.installedVersion(host, location)) !== null) {
          step = "updating";
          await this.installOrUpdate(host, location, "update");
        }
        this.refreshFailures.delete(host);
      } catch {
        // `status` shows this only once the host reports the integration
        // installed, so a host found or readable later is not marked Current.
        this.refreshFailures.add(host);
        // A host with no CLI has nothing to refresh: no log and no retry.
        if (step === "finding the host") continue;
        console.error(
          `BlindDrop: the ${HOSTS[host].name} integration could not be refreshed (${step} failed).`,
        );
        failed.push(host);
      }
    }
    return failed;
  }
}

export function createIntegrationManager(options) {
  return new IntegrationManager(options);
}
