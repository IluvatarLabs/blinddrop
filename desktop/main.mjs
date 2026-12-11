import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  safeStorage,
  screen,
  session as electronSession,
  shell,
  systemPreferences,
  Tray,
} from "electron";
import cluster from "node:cluster";
import { readFileSync, realpathSync } from "node:fs";
import { url as inspectorUrl } from "node:inspector";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import { bundledCommand, createIntegrationManager } from "./integrations.mjs";
import { createUpdater } from "./updater.mjs";

// What a program that starts BlindDrop can hand it before this module runs: a
// command line and an environment (SECURITY.md says what each one can do). The
// checks below are the first thing the main process does, before anything
// reads a vault, a sealed passphrase or the network. None of them applies
// while the Node inspector is open: only a proof build accepts --inspect
// (forge.config.mjs), and an open inspector already gives whoever started the
// app everything these checks withhold. Playwright starts a proof build so.
const INSPECTOR_OPEN = inspectorUrl() !== undefined;

// Variables read before this module runs, so deleting them here would change
// nothing, and which give the starting program something. With NODE_DEBUG
// (http, https) Node.js prints each request's options, headers and credentials
// included, to the output of whatever started the app. With
// NODE_COMPILE_CACHE it saves compiled code for the app's modules in a folder
// the starting program chose and loads it from there at the next start, which
// this check cannot stop once that folder holds code for this module. With
// ELECTRON_ENABLE_LOGGING (set at all, even empty; Electron reads it in
// PreSandboxStartup) Chromium logs every console message of the owner page
// with its source address, which carries the page's token. Electron's
// nodeOptions fuse covers none of them. The app does not start with any of
// them set. The other variables checked (the NODE_* and ELECTRON_* names
// compiled into the shipped Electron Framework, Node.js's and Electron's
// documentation, Chromium's Linux proxy variables and SSLKEYLOGFILE, and every
// process.env read in the packaged app.asar) need no refusal or delete beyond
// the ones here and below; on macOS a HOME that is not the account's turns
// sealing off (below). Chromium's other variables were not enumerated from its
// binary.
const REFUSED_VARIABLES = {
  NODE_DEBUG: "Node.js would print requests, credentials included, to the program that started BlindDrop",
  NODE_COMPILE_CACHE: "Node.js would load BlindDrop's code from a folder that program chose",
  ELECTRON_ENABLE_LOGGING: "Chromium would print its log, which can carry the address of BlindDrop's window with its access token, to the program that started BlindDrop",
};

// Command-line switches. Chromium and Node.js act on many, some before this
// module runs (V8 takes --js-flags first), and no list of the dangerous ones is
// complete: --js-flags=--trace printed the owner token, --log-net-log wrote the
// owner page's requests with their bodies, --proxy-server with
// --proxy-bypass-list=<-loopback> sent the owner page through the starting
// program's proxy, and --enable-logging --v=1 printed the page's address with
// its token. So the app does not start when its command line holds a switch
// it does not define. Allowed: --vault (the app's own option), and on macOS
// --use-mock-keychain (the test switch below, with which the release checks
// start a closed build) and the process serial number Launch Services
// sometimes adds (-psn_<n>_<n>; Chromium's chrome/browser/mac/relauncher.mm).
// No way of starting BlindDrop that its packaging or guides describe passes
// anything else. A switch is what Chromium parses as one
// (base/command_line.cc): an argument that, with surrounding whitespace
// removed, starts with "--" or "-" (also "/" on Windows) and is longer than
// the first of those it starts with, so a bare "--" or "-" is none. Chromium
// stops at a bare "--", but Electron still hands Node.js the options it allows
// from the whole command line (shell/common/node_bindings.cc), so every
// argument is checked, also after it.
// In Chromium's order (kSwitchPrefixes).
const SWITCH_PREFIXES = process.platform === "win32" ? ["--", "-", "/"] : ["--", "-"];
// Chromium also trims U+0085, which String.prototype.trim does not.
const SURROUNDING_WHITESPACE = /^[\s\u0085]+|[\s\u0085]+$/g;
const MAC_PROCESS_SERIAL = /^-psn_\d+_\d+$/;

/** @param {string} argument */
function allowedArgument(argument) {
  if (argument === "--vault" || argument.startsWith("--vault=")) return true;
  return process.platform === "darwin" && (argument === "--use-mock-keychain" || MAC_PROCESS_SERIAL.test(argument));
}

/**
 * Every argument Chromium would parse as a switch that the app does not allow,
 * trimmed, with its switch name (no prefix, no value), in order.
 *
 * @param {string[]} argv
 * @returns {{ argument: string, name: string }[]}
 */
function refusedSwitches(argv) {
  const refused = [];
  for (const argument of argv.slice(1)) {
    if (allowedArgument(argument)) continue;
    const trimmed = argument.replace(SURROUNDING_WHITESPACE, "");
    const prefix = SWITCH_PREFIXES.find(candidate => trimmed.startsWith(candidate));
    if (prefix !== undefined && trimmed.length > prefix.length) {
      refused.push({ argument: trimmed, name: trimmed.slice(prefix.length).split("=")[0] });
    }
  }
  return refused;
}

/**
 * The first argument Chromium would parse as a switch that the app does not allow, if any.
 *
 * @param {string[]} argv
 */
function refusedSwitch(argv) {
  return refusedSwitches(argv)[0]?.argument;
}

/** Why this start is refused, or undefined. */
function startupRefusal() {
  if (INSPECTOR_OPEN) return undefined;
  const variable = Object.keys(REFUSED_VARIABLES).find(name => process.env[name] !== undefined);
  if (variable !== undefined) {
    return `${variable} is set in the environment BlindDrop was started with. With it, ${REFUSED_VARIABLES[variable]}. Start BlindDrop without ${variable}.`;
  }
  // Node's IPC channel (NODE_CHANNEL_FD) and cluster worker state
  // (NODE_UNIQUE_ID), which Node reads and deletes before this module runs
  // (pre_execution.js setupChildProcessIpcChannel, initializeClusterIPC). With
  // both, every listen() in the app asks the starting program for its socket,
  // and the app builds its window's address, token included, from the port
  // that program answers. NODE_UNIQUE_ID without a command-line argument stays
  // in the environment, and cluster.isWorker covers it set up without a
  // channel, where listen() would never complete. No way of starting BlindDrop
  // opens an IPC channel to it (electron-forge's start uses inherited stdio).
  if (process.channel !== undefined || process.env.NODE_UNIQUE_ID !== undefined || cluster.isWorker) {
    return "It was started with a Node.js IPC channel or cluster worker state (NODE_CHANNEL_FD, NODE_UNIQUE_ID). With them, the program that started BlindDrop would answer for every port BlindDrop listens on, its window's address and access token included. Start BlindDrop from Finder, the Dock, the app menu or a terminal instead.";
  }
  const refused = refusedSwitch(process.argv);
  if (refused !== undefined) {
    const name = JSON.stringify(refused.split("=")[0].slice(0, 80));
    return `Its command line holds ${name}, a switch BlindDrop does not use. With such switches, the program that started BlindDrop can make it log, expose or reroute what it handles. Start BlindDrop without it.`;
  }
  return undefined;
}

const STARTUP_REFUSAL = startupRefusal();
if (STARTUP_REFUSAL !== undefined) {
  console.error(`BlindDrop did not start: ${STARTUP_REFUSAL}`);
  if (process.platform === "linux") {
    // Before the ready event a Linux error box goes to stderr only, which a
    // start from the app menu or at login never shows, so the box waits for
    // ready. Chromium acts on most of its switches between this module and
    // ready (with --remote-debugging-port its debugging server listened while
    // the box showed, seen on Linux), so every switch the app refuses is taken
    // off Chromium's command line first, also when the refusal is for a
    // variable. Switches read before this module runs (V8 flags, the zygote's
    // prefix, and the Node options Electron takes from the command line) stay
    // in effect; nothing else is set up while the box waits, and the owner
    // runtime never starts. The session's
    // spell-check list is emptied first, as on the normal start path below, so
    // a refused first start downloads no dictionary while the box waits.
    for (const { name } of refusedSwitches(process.argv)) app.commandLine.removeSwitch(name);
    // The box does not hold the main loop (a modal error box did, and with it
    // SIGTERM, which Electron turns into a quit); a refused start exits 1
    // either way.
    app.on("before-quit", () => app.exit(1));
    void app.whenReady()
      .then(() => {
        try {
          electronSession.defaultSession.setSpellCheckerLanguages([]);
        } catch {
          // The box still shows.
        }
        return dialog.showMessageBox({
          type: "error",
          title: "BlindDrop",
          message: "BlindDrop did not start",
          detail: STARTUP_REFUSAL,
          buttons: ["OK"],
          defaultId: 0,
          cancelId: 0,
        });
      })
      .catch(() => undefined)
      .finally(() => app.exit(1));
  } else {
    // Before the ready event this is a dialog on macOS and Windows.
    dialog.showErrorBox("BlindDrop did not start", STARTUP_REFUSAL);
    app.exit(1);
  }
}

// Variables read after this module runs: deleted here, which also keeps them
// from the agent apps' command-line tools the app runs (integrations.mjs).
// Programs started with `run --app` run under a separate Node-mode process and
// keep them.
// gRPC's own certificate store. @grpc/grpc-js, which the Modal SDK uses for
// Modal's control plane, trusts only the certificates in this file when it is
// set, so a program that starts the app with it and a proxy (grpc_proxy or
// https_proxy) reads the Modal token. No fuse covers it; grpc-js reads it when
// the SDK first loads, which is later.
delete process.env.GRPC_DEFAULT_SSL_ROOTS_FILE_PATH;
// NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks wherever a
// connection does not pin them. The credential and OAuth requests pin them
// (src/transport.ts) and so does gRPC, but fetch does not, which the Modal SDK
// uses to move large arguments and results, and Node honours HTTPS_PROXY for
// fetch with NODE_USE_ENV_PROXY=1. Node reads it at each connection.
delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
// Linux: with NODE_USE_SYSTEM_CA=1, Node trusts the system's certificate store,
// which it reads from the files SSL_CERT_FILE and SSL_CERT_DIR name when they
// are set (crypto_context.cc), so a program that starts the app could add its
// own certificate authority. Node reads NODE_USE_SYSTEM_CA when it starts
// (deleting it keeps it from child processes only), and the two file variables
// when the tls module first loads, after this module has run; deleting them
// leaves the root-owned system store. macOS and Windows read the system's own
// store and ignore the file variables.
delete process.env.SSL_CERT_FILE;
delete process.env.SSL_CERT_DIR;
delete process.env.NODE_USE_SYSTEM_CA;
// node-gyp-build-optional-packages loads cbor-extract's native add-on from the
// folder this names instead of the app's own, when the Modal SDK first loads
// (later). cbor-extract is the only package that loads an add-on that way.
delete process.env.CBOR_EXTRACT_PREBUILD;
// Chromium's --use-mock-keychain (macOS) seals with a fixed, published key
// ("mock_password", Chromium os_crypt) instead of the Keychain item, so a
// passphrase sealed in a run started with it can be unsealed by anyone. And
// macOS picks the keychains it searches from HOME (shown in an ordinary
// program; CFFIXED_USER_HOME changed nothing), so a run whose HOME is not the
// account's own home folder could seal under a Keychain item in keychains the
// starting program prepared. Nothing is sealed in either run, except in a proof
// build its drivers started (the inspector is open); stored passphrases are
// still tried. Under --use-mock-keychain the Keychain is not touched.
const MOCK_KEYCHAIN = process.platform === "darwin" && app.commandLine.hasSwitch("use-mock-keychain");
/** A folder as the file system resolves it (symlinks, a trailing slash), else as given. */
function resolvedFolder(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolvePath(path);
  }
}
/** HOME (os.homedir) is not the account's own home folder; also true when it is empty or relative, or either cannot be read. */
function otherHome() {
  try {
    const home = homedir();
    return !isAbsolute(home) || resolvedFolder(home) !== resolvedFolder(userInfo().homedir);
  } catch {
    return true;
  }
}
const OTHER_HOME = process.platform === "darwin" && otherHome();
const SEALING_REFUSED = (MOCK_KEYCHAIN || OTHER_HOME) && !INSPECTOR_OPEN;

const APP_TITLE = "BlindDrop";
const HELP_URL = "https://github.com/IluvatarLabs/blinddrop";
const VAULT_OPTION = "--vault";
const SETTINGS_FILE = "settings.json";
const VAULT_FILE = "vault.enc";
const PRELOAD = fileURLToPath(new URL("preload.cjs", import.meta.url));
const TRAY_ICON = fileURLToPath(new URL("assets/trayTemplate.png", import.meta.url));
const APP_ICON = fileURLToPath(
  new URL(process.platform === "win32" ? "assets/app.ico" : "assets/app.png", import.meta.url),
);
const LINUX_KEYRING_BACKENDS = new Set(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);
const PLUGIN_ROOT = app.isPackaged
  ? join(process.resourcesPath, "plugin")
  : fileURLToPath(new URL("node_modules/blinddrop/plugin/", import.meta.url));
// The bundled runtime's CLI. Hosts run its `agent` command, and agents its
// `run --app`, with this app's executable and ELECTRON_RUN_AS_NODE=1.
const AGENT_SCRIPT = app.isPackaged
  ? join(process.resourcesPath, "app.asar", "node_modules", "blinddrop", "dist", "cli.js")
  : fileURLToPath(new URL("node_modules/blinddrop/dist/cli.js", import.meta.url));
const START_FAILED_MESSAGE =
  "BlindDrop could not start the owner interface. Quit BlindDrop and start it again.";
const SHUTDOWN_FAILED_LOG = "BlindDrop: the owner interface did not shut down cleanly.";
const LOCK_FAILED_LOG = "BlindDrop: the owner interface could not lock every vault.";
const ABSOLUTE_PATH_REQUIRED = "A file path must be absolute.";

// The page's current `--surface` tokens. This is only the native frame and the
// flash before the page paints; the page owns every other colour.
const SURFACE_LIGHT = "#f6f6f7";
const SURFACE_DARK = "#292b2f";

/**
 * Window geometry per screen. The page names the screen; the app owns the size.
 *
 * @type {Record<string, { width: number, height: number, resizable: boolean, minWidth: number, minHeight: number }>}
 */
const SCREENS = {
  welcome: { width: 760, height: 560, resizable: false, minWidth: 0, minHeight: 0 },
  unlock: { width: 460, height: 520, resizable: false, minWidth: 0, minHeight: 0 },
  vault: { width: 1236, height: 818, resizable: true, minWidth: 980, minHeight: 640 },
  settings: { width: 720, height: 470, resizable: false, minWidth: 0, minHeight: 0 },
};
const SETTINGS_TABS = new Set(["general", "security", "sessions", "vault", "team", "advanced"]);
const IDLE_LOCK_MINUTES = new Set([1, 5, 15, 30, 60]);
/** A host whose launch refresh failed is refreshed again this long after each failed attempt. */
const INTEGRATION_RETRY_MS = 5 * 60 * 1000;
const LOCK_REQUIRED_COMMANDS = new Set([
  "new-connection",
  "new-secret",
  "import-env",
  "import-json",
  "backup",
  "focus-search",
  "mode-list",
  "mode-table",
  "toggle-sidebar",
  "view-connections",
  "view-secrets",
  "view-activity",
]);

/** @type {import("blinddrop/dist/ui.js").OwnerUi | null} */
let ui = null;
/** @type {Promise<void> | null} */
let shutdownPromise = null;
/** @type {Promise<void> | null} */
let prepareQuitPromise = null;
let shutdownComplete = false;
let installingUpdate = false;
let exitScheduled = false;
/** @type {ReturnType<typeof createUpdater>} */
let updater = null;
/** @type {import("electron").BrowserWindow | null} */
let mainWindow = null;
/** @type {Promise<void> | null} */
let mainWindowLoad = null;
/** @type {import("electron").BrowserWindow | null} */
let settingsWindow = null;
/** The screen currently occupying each native window. */
const windowScreens = new WeakMap();
/**
 * The owner's workspace placement for this app run. Compact lock/welcome
 * screens must not erase it, and closing the UI while the app remains resident
 * must not either.
 *
 * @type {{ bounds: import("electron").Rectangle, maximized: boolean } | null}
 */
let workspacePlacement = null;
/**
 * The menu-bar presence that keeps the app reachable while no window is open.
 * @type {import("electron").Tray | null}
 */
let tray = null;
/** The directory the owner server keeps `settings.json` and `session.json` in. */
let configDir = "";
/** @type {import("./integrations.mjs").IntegrationManager | null} */
let integrations = null;
/** @type {((enabled: boolean, execPath: string) => string) | null} */
let syncLinuxAutostart = null;
let integrationOperations = Promise.resolve();
/**
 * The pending retry of failed integration refreshes; at most one at a time.
 * @type {ReturnType<typeof setTimeout> | null}
 */
let integrationRetryTimer = null;
/** An agent's unlock request arrived before the launch window existed. */
let unlockRequestedAtLaunch = false;
/** An agent's connection request arrived before the launch window existed. */
let connectionRequestedAtLaunch = false;
/**
 * The Keychain item's one-time recreation (keychain-item.mjs), when this launch
 * started it; `settled` turns true once it has finished either way. Until
 * then nothing reaches safeStorage, so nothing is sealed or unsealed under the
 * item that is being deleted.
 *
 * @type {{ settled: boolean } | null}
 */
let keychainItem = null;
/** Power events currently bound to effective vault policies, by event name. */
const powerListeners = new Map();
/** @type {ReturnType<typeof setInterval> | null} */
let idleLockTimer = null;
let idleLockEnabled = false;
let idleLockCheckPending = false;

/**
 * Deny every new window and every navigation that leaves `allowedOrigin`.
 * `allowedOrigin` of `null` denies all navigation.
 *
 * @param {import("electron").WebContents} contents
 * @param {string | null} allowedOrigin
 */
function restrictNavigation(contents, allowedOrigin) {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, navigationUrl) => {
    let origin = null;
    try {
      origin = new URL(navigationUrl).origin;
    } catch {
      origin = null;
    }
    if (allowedOrigin === null || origin !== allowedOrigin) event.preventDefault();
  });
}

/**
 * Read the archive path from `--vault <path>` or `--vault=<path>`, mirroring the
 * command-line runtime's global option.
 *
 * Returns `undefined` when the option is absent, so the recorded or default
 * archive applies, and `null` when it is present without a usable value. A
 * malformed option is never treated as absent: falling back would open the
 * owner's real archive when another one was asked for.
 *
 * @param {string[]} argv
 * @returns {string | null | undefined}
 */
function parseVaultPath(argv) {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === VAULT_OPTION) {
      const value = argv[index + 1];
      if (typeof value !== "string" || value === "" || value.startsWith("-")) return null;
      return value;
    }
    if (argument.startsWith(`${VAULT_OPTION}=`)) {
      const value = argument.slice(VAULT_OPTION.length + 1);
      return value === "" ? null : value;
    }
  }
  return undefined;
}

/**
 * The archive the owner last had open, from the same settings file the owner
 * server writes. Any failure — no file yet, unreadable, not JSON, no record —
 * means the default archive, which is what a first launch needs anyway.
 *
 * @param {string} settingsPath
 * @returns {string | undefined}
 */
function recordedVaultPath(settingsPath) {
  try {
    const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
    const recorded = settings?.lastVault;
    if (typeof recorded === "string" && recorded.length > 0) return recorded;
  } catch {
    // No usable record; the caller falls back.
  }
  return undefined;
}

/**
 * Apply a screen's geometry to one window. The minimum comes first: macOS
 * clamps a smaller `setSize` to the minimum still in force from the last screen.
 *
 * @param {import("electron").BrowserWindow | null} window
 * @param {unknown} name
 */
function applyScreen(window, name) {
  if (window === null || window.isDestroyed()) return;
  const next = typeof name === "string" ? SCREENS[name] : undefined;
  if (next === undefined || windowScreens.get(window) === name) return;

  if (windowScreens.get(window) === "vault") rememberWorkspace(window);

  if (name === "vault" && workspacePlacement !== null) {
    if (window.isMaximized()) window.unmaximize();
    window.setMinimumSize(next.minWidth, next.minHeight);
    window.setResizable(next.resizable);
    window.setBounds(workspacePlacement.bounds);
    if (workspacePlacement.maximized) window.maximize();
  } else {
    if (window.isMaximized()) window.unmaximize();
    window.setMinimumSize(next.minWidth, next.minHeight);
    window.setResizable(next.resizable);
    resizeAroundCurrentCenter(window, next.width, next.height);
  }
  windowScreens.set(window, name);
}

/** Remember a user-sized workspace without replacing it with compact bounds. */
function rememberWorkspace(window) {
  if (window.isDestroyed() || windowScreens.get(window) !== "vault") return;
  workspacePlacement = {
    bounds: window.getNormalBounds(),
    maximized: window.isMaximized(),
  };
}

/**
 * Resize around the window's current centre and clamp only when the result
 * would leave the display work area. New windows are centred once by
 * `createWindow`; later screen changes preserve the owner's placement.
 */
function resizeAroundCurrentCenter(window, width, height) {
  const current = window.getBounds();
  const workArea = screen.getDisplayMatching(current).workArea;
  const desiredX = Math.round(current.x + (current.width - width) / 2);
  const desiredY = Math.round(current.y + (current.height - height) / 2);
  const maxX = workArea.x + Math.max(0, workArea.width - width);
  const maxY = workArea.y + Math.max(0, workArea.height - height);
  window.setBounds({
    x: Math.min(Math.max(desiredX, workArea.x), maxX),
    y: Math.min(Math.max(desiredY, workArea.y), maxY),
    width,
    height,
  });
}

function nativeBackgroundColor() {
  return nativeTheme.shouldUseDarkColors ? SURFACE_DARK : SURFACE_LIGHT;
}

/** Keep the native frame and pre-paint background aligned with the page. */
function refreshNativeAppearance() {
  const background = nativeBackgroundColor();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.setBackgroundColor(background);
  }
}

/**
 * @param {keyof typeof SCREENS} screenName
 * @param {boolean} [inactive] Show the window without taking keyboard focus.
 * @returns {import("electron").BrowserWindow}
 */
function createWindow(screenName, inactive = false) {
  const screen = SCREENS[screenName];
  const window = new BrowserWindow({
    show: !inactive,
    width: screen.width,
    height: screen.height,
    minWidth: screen.minWidth,
    minHeight: screen.minHeight,
    resizable: screen.resizable,
    title: APP_TITLE,
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 20 } }
      : { icon: APP_ICON }),
    backgroundColor: nativeBackgroundColor(),
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.center();
  if (inactive) window.showInactive();
  windowScreens.set(window, screenName);
  restrictNavigation(window.webContents, ui === null ? null : new URL(ui.url).origin);
  return window;
}

/**
 * Create the single owner window, wire its lifecycle, and load the owner page.
 * The `closed` handler leaves the app and the owner server running: closing the
 * window is not quitting, so the session keeps working from the menu bar.
 *
 * @param {boolean} [inactive] Show the window without taking keyboard focus.
 * @param {boolean} [launch] The app's launch window, whose Unlock screen tries
 *   Touch ID or Without asking on its own; a window opened later waits.
 * @returns {Promise<void>}
 */
function createMainWindow(inactive = false, launch = false) {
  mainWindow = createWindow("welcome", inactive);
  mainWindow.on("close", () => {
    rememberWorkspace(mainWindow);
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    if (settingsWindow !== null && !settingsWindow.isDestroyed()) settingsWindow.close();
  });
  mainWindowLoad = mainWindow.loadURL(launch ? `${ui.launchUrl}&launch=1` : ui.launchUrl);
  return mainWindowLoad;
}

function focusApp() {
  if (process.platform === "darwin") app.focus({ steal: true });
  else app.focus();
}

/**
 * Reopen the owner window: focus the one already open, else create it exactly as
 * the first launch did. One window at a time. A no-op until the owner server is
 * ready, so an early `activate` at launch cannot make a second window.
 */
function showWindow() {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    focusApp();
    return;
  }
  if (ui === null || mainWindowLoad === null) return;
  void createMainWindow();
  focusApp();
}

/**
 * Open the settings window, or focus the one already open. It has no parent:
 * closing it leaves the session and the main window alone.
 *
 * @param {unknown} tab
 */
function openSettings(tab) {
  const requestedTab = typeof tab === "string" && SETTINGS_TABS.has(tab) ? tab : null;
  if (settingsWindow !== null && !settingsWindow.isDestroyed()) {
    const target = settingsWindow;
    const selectTab = () => {
      if (!target.isDestroyed() && requestedTab !== null) {
        target.webContents.send("command", "settings-tab", requestedTab);
      }
    };
    if (requestedTab !== null && target.webContents.isLoadingMainFrame()) {
      target.webContents.once("did-finish-load", selectTab);
    } else if (requestedTab !== null) {
      selectTab();
    }
    if (target.isMinimized()) target.restore();
    target.show();
    target.focus();
    focusApp();
    return;
  }
  if (ui === null) return;
  const name = requestedTab ?? "general";
  settingsWindow = createWindow("settings");
  settingsWindow.on("closed", () => {
    settingsWindow = null;
  });
  void settingsWindow.loadURL(
    `${ui.launchUrl}&screen=settings&tab=${encodeURIComponent(name)}`,
  );
  focusApp();
}

/**
 * Deliver a workspace command to the one main page. If the app is resident
 * with no main window, recreate it and wait for its page before dispatching.
 * Settings never becomes an accidental command target.
 *
 * @param {string} name
 */
async function sendMainCommand(name) {
  if (ui === null) return;
  let target = mainWindow;
  let load = mainWindowLoad;
  if (target === null || target.isDestroyed()) {
    load = createMainWindow();
    target = mainWindow;
  }
  if (load !== null) await load;
  if (target === null || target.isDestroyed()) return;
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
  focusApp();
  if (target === mainWindow && !target.isDestroyed()) target.webContents.send("command", name);
}

/** Refresh every owner view from the runtime's authoritative state. */
function refreshWindows(detail) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send("command", "refresh-state", detail);
  }
}

/**
 * An agent's call needs a locked vault. The runtime calls this once per new
 * unlock request. Show the main window and reload its state now, because the
 * page's own refresh skips hidden windows and open dialogs; the page opens the
 * unlock. BlindDrop takes keyboard focus only when none of its windows has it:
 * otherwise the owner may be typing a passphrase in another BlindDrop window,
 * which keeps its keystrokes and stays in front. Before the launch creates its
 * window, opening one here would make a second window: the launch window reads
 * the request from its initial state, and the launch brings it forward.
 */
function showUnlockRequest() {
  if (ui === null || mainWindowLoad === null) {
    unlockRequestedAtLaunch = true;
    return;
  }
  const focused = BrowserWindow.getFocusedWindow();
  if (focused === null) {
    showWindow();
  } else {
    // A minimized window is left minimized: restoring it can take focus.
    if (mainWindow === null || mainWindow.isDestroyed()) void createMainWindow(true);
    else if (!mainWindow.isMinimized()) mainWindow.showInactive();
    focused.moveTop();
  }
  refreshWindows();
  if (focused === null) {
    if (process.platform === "darwin") app.focus({ steal: true });
    else app.focus();
  }
}

/**
 * An agent's call needs a locked vault (its Without asking vaults were already
 * unlocked where the call asked). Before any window, the runtime shows the
 * system Touch ID prompt for each Touch ID vault the request names, one at a
 * time, or for a request that names none, the vault the Unlock screen would
 * select; it stops at Lock All or Quit. The window comes up only while a vault the
 * request needs is still locked, and the page asks for its passphrase without
 * prompting for Touch ID itself.
 *
 * @param {import("blinddrop/dist/ui.js").UnlockRequest} request
 */
async function handleUnlockRequest(request) {
  const session = ui;
  if (session === null || mainWindowLoad === null) {
    unlockRequestedAtLaunch = true;
    return;
  }
  let unlocked = false;
  try {
    unlocked = await session.quickUnlockRequest(request);
  } catch {
    // The passphrase prompt below remains the fallback.
  }
  // Lock All or Quit ended it (null): no window; a later request asks again.
  if (ui !== session || unlocked === null) return;
  if (unlocked) refreshLockRequiredMenuItems();
  if (session.unlockRequest() !== null) showUnlockRequest();
  else if (unlocked) refreshWindows();
}

/**
 * The page's Touch ID or Without asking unlock when the owner asked, or for an
 * agent request's prompt, the outcome of the app's own attempt. Failures reach
 * the page as a static code; nothing else crosses the bridge.
 *
 * @param {unknown} name
 * @param {unknown} owner
 */
async function quickUnlock(name, owner) {
  if (ui === null || typeof name !== "string") return "failed";
  try {
    return await ui.quickUnlock(name, owner === true);
  } catch {
    return "failed";
  }
}

/**
 * Settings → Vaults → Unlock.
 *
 * @param {unknown} name
 * @param {unknown} mode
 */
async function setUnlockMode(name, mode) {
  if (ui === null || typeof name !== "string" || typeof mode !== "string") return "failed";
  try {
    return await ui.setUnlockMode(name, mode);
  } catch {
    return "failed";
  }
}

/** The owner runtime, rather than a renderer or window, owns lock state. */
function hasUnlockedVaults() {
  return ui?.hasUnlockedVaults() === true;
}

function canPromptTouchID() {
  return (
    process.platform === "darwin" &&
    typeof systemPreferences.canPromptTouchID === "function" &&
    systemPreferences.canPromptTouchID()
  );
}

function promptTouchID(reason) {
  if (!canPromptTouchID() || typeof systemPreferences.promptTouchID !== "function") {
    return Promise.reject(new Error("Touch ID is not available."));
  }
  return systemPreferences.promptTouchID(reason);
}

/** The Keychain step has started in this launch and not finished. */
function keychainStepPending() {
  return keychainItem !== null && !keychainItem.settled;
}

function isEncryptionAvailable() {
  if (keychainStepPending()) return false;
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform === "linux") {
      // Fail closed unless a real OS keyring is active; never seal with basic_text.
      if (typeof safeStorage.getSelectedStorageBackend !== "function") return false;
      if (!LINUX_KEYRING_BACKENDS.has(safeStorage.getSelectedStorageBackend())) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Keep native commands aligned with the owner runtime's current lock state. */
function refreshLockRequiredMenuItems() {
  const menu = Menu.getApplicationMenu();
  if (menu !== null) {
    const enabled = hasUnlockedVaults();
    const lock = menu.getMenuItemById("command:lock");
    if (lock !== null) lock.enabled = enabled;
    for (const command of LOCK_REQUIRED_COMMANDS) {
      const item = menu.getMenuItemById(`command:${command}`);
      if (item !== null) item.enabled = enabled;
    }
  }
  if (process.platform !== "darwin" && tray !== null && !tray.isDestroyed()) {
    tray.setContextMenu(buildTrayMenu());
  }
}

/**
 * Lock every vault through the owner runtime, independent of window/focus.
 * Cancel older unlock input immediately; reload after session synchronization.
 */
async function lockAll() {
  const session = ui;
  if (session === null) return;
  try {
    const completion = session.lockAll();
    refreshWindows({ lock: "all", intent: true });
    await completion;
    refreshLockRequiredMenuItems();
    refreshWindows();
  } catch {
    console.error(LOCK_FAILED_LOG);
  }
}

/**
 * Apply one automatic-lock event through the owner runtime's saved policies.
 * Windows hear about it only when it locked something; each page then cancels
 * unlock work and editors for exactly the vaults the resulting state shows
 * locked, never for a vault it predicts.
 */
async function lockForEvent(reason, idleSeconds = 0) {
  const session = ui;
  if (session === null) return;
  try {
    const changed = await session.lockForEvent(reason, idleSeconds);
    if (changed) {
      refreshLockRequiredMenuItems();
      refreshWindows();
    }
  } catch {
    console.error(LOCK_FAILED_LOG);
  }
}

/**
 * @param {string} label
 * @param {string} command
 * @param {string} [accelerator]
 * @returns {import("electron").MenuItemConstructorOptions}
 */
function item(label, command, accelerator) {
  const requiresUnlocked = LOCK_REQUIRED_COMMANDS.has(command);
  return {
    id: `command:${command}`,
    label,
    enabled: !requiresUnlocked || hasUnlockedVaults(),
    ...(accelerator === undefined ? {} : { accelerator }),
    click: () => {
      if (requiresUnlocked && !hasUnlockedVaults()) {
        refreshLockRequiredMenuItems();
        return;
      }
      void sendMainCommand(command);
    },
  };
}

/** Keep the macOS Check for Updates… menu item aligned with updater state. */
function refreshUpdateMenuItem() {
  if (updater === null) return;
  const check = Menu.getApplicationMenu()?.getMenuItemById("command:check-for-updates");
  if (check !== null && check !== undefined) check.enabled = updater.canCheck;
}

/** Build the one application menu. macOS keeps its app menu; Linux and Windows use a standard menu bar. */
function buildMenu() {
  const lockItem = {
    id: "command:lock",
    label: "Lock All",
    accelerator: process.platform === "darwin" ? "Command+L" : "Ctrl+L",
    enabled: hasUnlockedVaults(),
    click: () => {
      if (hasUnlockedVaults()) void lockAll();
      else refreshLockRequiredMenuItems();
    },
  };
  const checkForUpdatesItem = updater === null
    ? []
    : [{
        id: "command:check-for-updates",
        label: "Check for Updates\u2026",
        enabled: updater.canCheck,
        click: () => updater?.checkForUpdates(),
      }];
  /** @type {import("electron").MenuItemConstructorOptions[]} */
  const template = process.platform === "darwin"
    ? [
        {
          label: APP_TITLE,
          submenu: [
            item(`About ${APP_TITLE}`, "about"),
            ...checkForUpdatesItem,
            { type: "separator" },
            {
              label: "Settings…",
              accelerator: "Command+,",
              click: () => openSettings(),
            },
            { type: "separator" },
            lockItem,
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit" },
          ],
        },
        {
          label: "File",
          submenu: [
            item("New connection…", "new-connection", "Command+N"),
            item("New secret…", "new-secret", "Shift+Command+N"),
            { type: "separator" },
            item("Import .env file…", "import-env"),
            item("Import connection definition…", "import-json"),
            { type: "separator" },
            item("Open vault…", "open-vault", "Command+O"),
            item("Export Encrypted Vault…", "backup"),
            { type: "separator" },
            { role: "close", label: "Close window" },
          ],
        },
        {
          label: "Edit",
          submenu: [
            { role: "undo" },
            { role: "redo" },
            { type: "separator" },
            { role: "cut" },
            { role: "copy" },
            { role: "paste" },
            { role: "selectAll" },
            { type: "separator" },
            item("Find", "focus-search", "Command+F"),
          ],
        },
        {
          label: "View",
          submenu: [
            item("As list", "mode-list", "Command+1"),
            item("As table", "mode-table", "Command+2"),
            { type: "separator" },
            item("Show sidebar", "toggle-sidebar", "Control+Command+S"),
            { type: "separator" },
            item("Connections", "view-connections"),
            item("Secrets", "view-secrets"),
            item("Activity", "view-activity"),
            { type: "separator" },
            { role: "togglefullscreen" },
          ],
        },
        {
          label: "Window",
          submenu: [
            { role: "minimize" },
            { role: "zoom" },
            { type: "separator" },
            { role: "front" },
          ],
        },
        {
          role: "help",
          submenu: [
            {
              label: `${APP_TITLE} Help`,
              click: () => {
                void shell.openExternal(HELP_URL);
              },
            },
            item("Keyboard shortcuts", "shortcuts", "Command+/"),
          ],
        },
      ]
    : [
        {
          label: "File",
          submenu: [
            item("New connection…", "new-connection", "Ctrl+N"),
            item("New secret…", "new-secret", "Ctrl+Shift+N"),
            { type: "separator" },
            item("Import .env file…", "import-env"),
            item("Import connection definition…", "import-json"),
            { type: "separator" },
            item("Open vault…", "open-vault", "Ctrl+O"),
            item("Export Encrypted Vault…", "backup"),
            { type: "separator" },
            {
              label: "Settings…",
              accelerator: "Ctrl+,",
              click: () => openSettings(),
            },
            lockItem,
            { type: "separator" },
            { role: "close", label: "Close window" },
            { role: "quit", label: "Quit", accelerator: "Ctrl+Q" },
          ],
        },
        {
          label: "Edit",
          submenu: [
            { role: "undo" },
            { role: "redo" },
            { type: "separator" },
            { role: "cut" },
            { role: "copy" },
            { role: "paste" },
            { role: "selectAll" },
            { type: "separator" },
            item("Find", "focus-search", "Ctrl+F"),
          ],
        },
        {
          label: "View",
          submenu: [
            item("As list", "mode-list", "Ctrl+1"),
            item("As table", "mode-table", "Ctrl+2"),
            { type: "separator" },
            item("Show sidebar", "toggle-sidebar", "Ctrl+Shift+S"),
            { type: "separator" },
            item("Connections", "view-connections"),
            item("Secrets", "view-secrets"),
            item("Activity", "view-activity"),
            { type: "separator" },
            { role: "togglefullscreen" },
          ],
        },
        {
          label: "Window",
          submenu: [
            { role: "minimize" },
            { role: "close" },
          ],
        },
        {
          role: "help",
          submenu: [
            {
              label: `${APP_TITLE} Help`,
              click: () => {
                void shell.openExternal(HELP_URL);
              },
            },
            item("Keyboard shortcuts", "shortcuts", "Ctrl+/"),
            { type: "separator" },
            item(`About ${APP_TITLE}`, "about"),
          ],
        },
      ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  refreshLockRequiredMenuItems();
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: `Open ${APP_TITLE}`, click: () => showWindow() },
    { label: "Settings…", click: () => openSettings() },
    {
      label: "Lock All",
      enabled: hasUnlockedVaults(),
      click: () => {
        if (hasUnlockedVaults()) void lockAll();
        else refreshLockRequiredMenuItems();
      },
    },
    { type: "separator" },
    { label: `Quit ${APP_TITLE}`, click: () => app.quit() },
  ]);
}

/**
 * The menu-bar / system-tray presence that keeps the app reachable with no
 * window. macOS uses the monochrome template icon; Linux and Windows use the
 * colour app icon. All platforms expose Open, Settings, Lock All, and Quit.
 */
function createTray() {
  try {
    let image;
    if (process.platform === "darwin") {
      image = nativeImage.createFromPath(TRAY_ICON);
      image.setTemplateImage(true);
    } else if (process.platform === "win32") {
      image = nativeImage.createFromPath(APP_ICON);
    } else {
      image = nativeImage.createFromPath(APP_ICON).resize({ width: 22, height: 22 });
    }
    tray = new Tray(image);
    tray.setToolTip(APP_TITLE);
    if (process.platform === "darwin") {
      // Rebuild on each open so Lock All reflects the current unlocked state.
      tray.on("right-click", () => tray?.popUpContextMenu(buildTrayMenu()));
    } else {
      tray.setContextMenu(buildTrayMenu());
    }
    tray.on("click", () => showWindow());
  } catch {
    tray = null;
  }
}

/**
 * Forward one power event to the saved effective vault policies, or stop forwarding it. Registering
 * the same event twice is a no-op, so the page may call `applySettings` after
 * every settings write.
 *
 * @param {"suspend" | "lock-screen"} event
 * @param {"sleep" | "screen-lock"} reason
 * @param {boolean} on
 */
function forwardPowerEvent(event, reason, on) {
  const registered = powerListeners.get(event);
  if (on && registered === undefined) {
    const listener = () => {
      void lockForEvent(reason);
    };
    powerMonitor.on(event, listener);
    powerListeners.set(event, listener);
  } else if (!on && registered !== undefined) {
    powerMonitor.removeListener(event, registered);
    powerListeners.delete(event);
  }
}

/**
 * Apply the saved idle-lock threshold to Electron's system-wide idle clock.
 * The timer lives in the main process, so closing every window does not stop it.
 *
 * @param {boolean} on
 */
function applyIdleLock(on) {
  if (on === idleLockEnabled) return;
  if (idleLockTimer !== null) {
    clearInterval(idleLockTimer);
    idleLockTimer = null;
  }
  idleLockEnabled = on;
  if (!on) return;
  idleLockTimer = setInterval(() => {
    if (!hasUnlockedVaults() || idleLockCheckPending) return;
    idleLockCheckPending = true;
    void lockForEvent("idle", powerMonitor.getSystemIdleTime())
      .finally(() => { idleLockCheckPending = false; });
  }, 1000);
}

/**
 * @param {unknown} settings
 */
async function applySettings(settings) {
  const value = typeof settings === "object" && settings !== null ? settings : {};
  nativeTheme.themeSource = ["system", "light", "dark"].includes(value.appearance)
    ? value.appearance
    : "system";
  refreshNativeAppearance();
  // Only touch the login item when the setting differs: macOS refuses the call for an
  // unsigned build and logs an error even when nothing would change. Linux uses XDG autostart.
  const openAtLogin = value.openAtLogin === true;
  if (process.platform === "linux") {
    try {
      syncLinuxAutostart?.(openAtLogin, process.execPath);
    } catch {
      console.error("BlindDrop: could not update the Linux autostart entry.");
    }
  } else if (app.getLoginItemSettings().openAtLogin !== openAtLogin) {
    app.setLoginItemSettings({ openAtLogin });
  }
  if (process.platform === "darwin" && app.dock !== undefined) {
    const showDockIcon = value.showDockIcon !== false;
    if (app.dock.isVisible() !== showDockIcon) {
      if (showDockIcon) await app.dock.show();
      else app.dock.hide();
    }
  }
  const policies = typeof value.vaultLockPolicies === "object" &&
      value.vaultLockPolicies !== null && !Array.isArray(value.vaultLockPolicies)
    ? Object.values(value.vaultLockPolicies)
    : [];
  const policyUses = (key, predicate) => policies.some(policy =>
    typeof policy === "object" && policy !== null && predicate(policy[key]));
  forwardPowerEvent(
    "suspend",
    "sleep",
    value.lockOnSleep === true || policyUses("lockOnSleep", entry => entry === true),
  );
  // Electron delivers `lock-screen` on macOS and Windows only.
  if (process.platform !== "linux") {
    forwardPowerEvent(
      "lock-screen",
      "screen-lock",
      value.lockOnScreenLock === true || policyUses("lockOnScreenLock", entry => entry === true),
    );
  }
  applyIdleLock(
    (value.idleLockMinutes > 0 && IDLE_LOCK_MINUTES.has(value.idleLockMinutes)) ||
      policyUses("idleLockMinutes", entry => entry > 0 && IDLE_LOCK_MINUTES.has(entry)),
  );
  refreshLockRequiredMenuItems();
}

/**
 * Serialize native host CLI work. A separate settled tail keeps one failed host
 * command from poisoning later status, update or refresh operations.
 *
 * @template T
 * @param {() => T | Promise<T>} operation
 * @returns {Promise<T>}
 */
function serializeIntegration(operation) {
  const result = integrationOperations.then(operation, operation);
  integrationOperations = result.then(() => undefined, () => undefined);
  return result;
}

/**
 * Refresh the managed integrations in the background: every host at launch,
 * then, five minutes after each attempt, the hosts whose CLI was found but
 * whose refresh failed, until none remain. The integration queue keeps it from
 * overlapping Settings' Install, Update and Remove. The next attempt is armed
 * only when the previous one settles and never once shutdown has cleared `ui`,
 * so at most one timer exists.
 *
 * @param {string[]} [retry] Hosts the previous attempt returned.
 */
function refreshIntegrations(retry) {
  void serializeIntegration(() => integrations.refresh(retry)).then(failed => {
    if (ui === null || failed.length === 0) return;
    integrationRetryTimer = setTimeout(() => {
      integrationRetryTimer = null;
      refreshIntegrations(failed);
    }, INTEGRATION_RETRY_MS);
  });
}

/**
 * Settings → Team (macOS and Linux; BlindDrop Team has no Windows members).
 * The pasted invite crosses the bridge once, is checked with the team host by
 * the same probe and call each `agent --team` call makes, and is then saved by
 * `team join`'s own function, so the app and the CLI cannot disagree. Nothing
 * here logs, returns or shows the invite or its pass.
 */
const TEAM_CHECK_MS = 60_000;
const TEAM_INVALID_INVITE = "That is not a team invite. Paste the whole invite your team admin sent.";
/** @type {Promise<any> | null} */
let teamModules = null;

/** The core's member client, loaded on first use. */
function loadTeam() {
  teamModules ??= Promise.all([
    import("blinddrop/dist/team-invite.js"),
    import("blinddrop/dist/team-client.js"),
    import("blinddrop/dist/agent.js"),
    import("blinddrop/dist/errors.js"),
  ]).then(([invite, client, agent, errors]) => ({
    decodeInvite: invite.decodeInvite,
    joinTeam: client.joinTeam,
    leaveTeam: client.leaveTeam,
    readTeamFile: client.readTeamFile,
    checkTeam: agent.checkTeam,
    licenseLapsed: errors.LICENSE_LAPSED_MESSAGE,
  }));
  teamModules.catch(() => {
    teamModules = null;
  });
  return teamModules;
}

/** What Settings shows of a joined team: the member name, the route and the address. Never the pass. */
function teamView(team) {
  const { route } = team;
  return route.kind === "https"
    ? { name: team.name, route: "HTTPS", address: route.url }
    : { name: team.name, route: "SSH", address: `${route.user}@${route.host}${route.port === 22 ? "" : `:${route.port}`}` };
}

/** Names of the agent apps in `hosts` (integration ids), joined for a sentence. */
function hostNames(hosts, conjunction = "and") {
  const names = hosts.map(host => integrations.hostName(host));
  return names.length < 3
    ? names.join(` ${conjunction} `)
    : `${names.slice(0, -1).join(", ")} ${conjunction} ${names.at(-1)}`;
}

async function teamStatus() {
  if (process.platform === "win32" || integrations === null) return { available: false };
  const team = await loadTeam();
  let joined = null;
  let damaged = false;
  try {
    joined = team.readTeamFile() ?? null;
  } catch {
    damaged = true;
  }
  let servers = null;
  try {
    servers = await integrations.teamServers();
  } catch {
    // Shown as unavailable; Leave and Add report the failure when used.
  }
  return { available: true, joined: joined !== null || damaged, damaged, team: joined && teamView(joined), servers };
}

/** The check's error as the sentence Settings shows: what failed and what the person can do. */
function teamCheckMessage(invite, error, licenseLapsed) {
  const { route } = invite;
  if (error.code === "HOST_UNREACHABLE") {
    if (route.kind === "https") {
      return `BlindDrop could not reach the team host at ${route.url}. Check that this computer can reach it, for example on the team's network or VPN, then try again. If it still fails, your team admin can check the address and certificate in the invite.`;
    }
    return `BlindDrop could not reach the team host over SSH as ${route.user}@${route.host}. Check that this computer can reach it and that your team admin added your SSH public key: BlindDrop uses your default SSH key. To use another key file, join in a terminal with: ${bundledCommand(process.execPath, AGENT_SCRIPT)} team join --ssh-key KEY_FILE`;
  }
  if (error.code === "ACCESS_DENIED") {
    return error.message === licenseLapsed
      ? `The team host refused the invite: ${licenseLapsed} Ask your team admin.`
      : "The team host refused this invite. It may have been removed or replaced: ask your team admin for a new one.";
  }
  if (error.code === "TIMEOUT" || error.code === "SESSION_CLOSED") {
    return "The team host did not answer in time. Try again, or ask your team admin.";
  }
  return `The team host could not check the invite (${String(error.code)}). Try again, or ask your team admin.`;
}

/** Adds the team server to every agent app found; the sentence for any it could not be added to, or "". */
async function addTeamServers() {
  let failed;
  try {
    failed = await integrations.addTeamServers();
  } catch {
    return "BlindDrop could not read or update where it added the team server.";
  }
  if (failed.length === 0) return "";
  // Claude Code, Codex and Grok Build refuse an entry of that name BlindDrop did not add; Gemini CLI replaces it.
  const refusing = failed.filter(host => host !== "gemini");
  const what = refusing.includes("grok") ? "a server or plugin" : "a server";
  const taken = refusing.length > 0
    ? ` If ${hostNames(refusing, "or")} already has ${what} named ${integrations.teamServerName} that BlindDrop did not add, remove it there first.`
    : "";
  return `BlindDrop could not add the team server to ${hostNames(failed)}. Try again.${taken}`;
}

async function joinTeamFromSettings(invite) {
  if (process.platform === "win32" || integrations === null) {
    return { ok: false, status: { available: false }, error: { message: "BlindDrop Team is not available on Windows." } };
  }
  const team = await loadTeam();
  let decoded;
  try {
    decoded = team.decodeInvite(typeof invite === "string" ? invite : "");
  } catch {
    return { ok: false, status: await teamStatus(), error: { message: TEAM_INVALID_INVITE } };
  }
  const before = await teamStatus();
  if (before.joined) {
    return { ok: false, status: before, error: { message: "This computer has already joined a team. Leave it first." } };
  }
  const checked = await team.checkTeam(decoded, AbortSignal.timeout(TEAM_CHECK_MS));
  const error = checked.isError ? (checked.structuredContent?.error ?? { code: "UPSTREAM_ERROR" }) : undefined;
  // VAULT_LOCKED comes after the host has accepted the pass: the join stands.
  if (error !== undefined && error.code !== "VAULT_LOCKED") {
    // The SSH route's check wrote the invite's host key; with no team joined, nothing of it stays.
    try {
      team.leaveTeam();
    } catch {
      // Only that public host key; the next join replaces it.
    }
    return { ok: false, status: before, error: { message: teamCheckMessage(decoded, error, team.licenseLapsed) } };
  }
  try {
    team.joinTeam(invite);
  } catch {
    return { ok: false, status: before, error: { message: "BlindDrop could not save the invite on this computer." } };
  }
  const warning = await addTeamServers();
  return {
    ok: true,
    status: await teamStatus(),
    ...(error?.code === "VAULT_LOCKED"
      ? { notice: "The team host is locked: a team admin must unlock it before your agents can use its connections." }
      : {}),
    ...(warning ? { warning } : {}),
  };
}

async function addTeamServersFromSettings() {
  const before = await teamStatus();
  if (!before.available || !before.joined) return { ok: false, status: before, error: { message: "Join a team first." } };
  const warning = await addTeamServers();
  return { ok: !warning, status: await teamStatus(), ...(warning ? { error: { message: warning } } : {}) };
}

async function leaveTeamFromSettings() {
  if (process.platform === "win32" || integrations === null) return { ok: false, status: { available: false } };
  const team = await loadTeam();
  try {
    team.leaveTeam();
  } catch {
    return { ok: false, status: await teamStatus(), error: { message: "BlindDrop could not delete this computer's team file." } };
  }
  let failed;
  try {
    failed = await integrations.removeTeamServers();
  } catch {
    return { ok: false, status: await teamStatus(), error: { message: "Left the team, but BlindDrop could not read where it added the team server." } };
  }
  if (failed.length > 0) {
    const commands = failed.map(host => integrations.teamRemoveCommand(host)).join("; ");
    return { ok: false, status: await teamStatus(), error: { message: `Left the team, but BlindDrop could not remove the team server from ${hostNames(failed)}. Remove it there with: ${commands}` } };
  }
  return { ok: true, status: await teamStatus() };
}

/** A Settings → Team step, with any unexpected failure as a message instead of a rejected call. */
async function teamStep(step) {
  try {
    return await step();
  } catch {
    return { ok: false, status: await teamStatus().catch(() => ({ available: false })), error: { message: "BlindDrop could not complete that. Try again." } };
  }
}

/**
 * @param {unknown} kind
 * @returns {Promise<string | null>}
 */
async function chooseVault(kind) {
  if (kind === "open") {
    const result = await dialog.showOpenDialog({
      filters: [{ name: "Vault", extensions: ["enc"] }],
      properties: ["openFile"],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  }
  if (kind === "create") {
    const result = await dialog.showSaveDialog({ defaultPath: join(configDir, VAULT_FILE) });
    return result.canceled ? null : (result.filePath || null);
  }
  if (kind === "backup") {
    const today = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog({
      defaultPath: join(app.getPath("documents"), `vault-${today}.enc`),
    });
    return result.canceled ? null : (result.filePath || null);
  }
  return null;
}

/**
 * Pick the one setup-backup folder. Backup may create a new folder; restore
 * only selects an existing source. The owner API validates its contents.
 *
 * @param {unknown} kind
 * @returns {Promise<string | null>}
 */
async function chooseSetupFolder(kind) {
  if (kind === "backup") {
    const today = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog({
      title: "Back Up Setup",
      defaultPath: join(app.getPath("documents"), `BlindDrop Setup ${today}`),
      buttonLabel: "Back Up",
    });
    return result.canceled ? null : (result.filePath || null);
  }
  if (kind === "restore") {
    const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  }
  return null;
}

/**
 * @param {unknown} target
 * @returns {string}
 */
function absolutePath(target) {
  if (typeof target !== "string" || !isAbsolute(target)) throw new Error(ABSOLUTE_PATH_REQUIRED);
  return target;
}

/** The whole bridge. Nothing else crosses from the page into the app. */
function registerBridge() {
  ipcMain.handle("desktop:choose-vault", (_event, kind) => chooseVault(kind));
  ipcMain.handle("desktop:choose-setup-folder", (_event, kind) => chooseSetupFolder(kind));
  ipcMain.handle("desktop:reveal-path", (_event, target) => {
    shell.showItemInFolder(absolutePath(target));
  });
  ipcMain.handle("desktop:trash-path", (_event, target) => shell.trashItem(absolutePath(target)));
  ipcMain.handle("desktop:set-screen", (event, name) => {
    applyScreen(BrowserWindow.fromWebContents(event.sender), name);
  });
  ipcMain.handle("desktop:open-settings", (_event, tab) => {
    openSettings(tab);
  });
  ipcMain.handle("desktop:send-main-command", (_event, name) => sendMainCommand(name));
  ipcMain.handle("desktop:apply-settings", (_event, settings) => applySettings(settings));
  ipcMain.handle("desktop:get-integrations", () =>
    serializeIntegration(() => integrations?.getIntegrations()),
  );
  ipcMain.handle("desktop:manage-integration", (_event, input) =>
    serializeIntegration(() => integrations?.manageIntegration(input)),
  );
  // Settings → Team: they run agent apps' commands, so they wait their turn with the integrations.
  ipcMain.handle("desktop:get-team", () => serializeIntegration(() => teamStep(teamStatus)));
  ipcMain.handle("desktop:join-team", (_event, invite) =>
    serializeIntegration(() => teamStep(() => joinTeamFromSettings(invite))),
  );
  ipcMain.handle("desktop:add-team-servers", () => serializeIntegration(() => teamStep(addTeamServersFromSettings)));
  ipcMain.handle("desktop:leave-team", () => serializeIntegration(() => teamStep(leaveTeamFromSettings)));
  ipcMain.handle("desktop:quick-unlock", (_event, name, owner) => quickUnlock(name, owner));
  ipcMain.handle("desktop:set-unlock-mode", (_event, name, mode) => setUnlockMode(name, mode));
  // On macOS, check Touch ID only so the Keychain is never touched until the owner chooses
  // Touch ID or Without asking. On Linux and Windows, also report safeStorage availability.
  // sealingRefused (macOS) touches nothing: the run seals nothing (SEALING_REFUSED).
  ipcMain.handle("desktop:unlock-availability", () => ({
    touchId: canPromptTouchID(),
    encryption: process.platform === "darwin" ? null : isEncryptionAvailable(),
    sealingRefused: SEALING_REFUSED,
  }));
  ipcMain.handle("desktop:get-update-settings", () =>
    updater === null ? { available: false, autoUpdate: false } : updater.getSettings(),
  );
  ipcMain.handle("desktop:set-auto-update", (_event, enabled) => {
    if (updater === null) return { available: false, autoUpdate: false };
    if (typeof enabled !== "boolean") return updater.getSettings();
    return updater.setAutoUpdate(enabled);
  });
}

/**
 * Native macOS automatic updates through Electron's built-in `autoUpdater`
 * (Squirrel.Mac) reading GitHub Releases `RELEASES-darwin-<arch>.json`, only
 * in a signed packaged macOS build whose packaged package.json names a GitHub
 * repository (`forge.config.mjs`). Makes no network requests until
 * `updater.start()` or `Check for Updates…` runs; any other build gets `null`
 * (no menu item, no Settings toggle, zero requests). A failure here never
 * affects the app.
 */
function initUpdater() {
  if (!app.isPackaged || process.platform !== "darwin") return null;
  try {
    const manifest = JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8"));
    return createUpdater({
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
      repository: manifest.repository,
      currentVersion: app.getVersion(),
      userDataDir: app.getPath("userData"),
      autoUpdater,
      showDialog: options => dialog.showMessageBox(options),
      quitAndInstall: quitAndInstallUpdate,
      onStateChange: refreshUpdateMenuItem,
    });
  } catch {
    // Updating is a convenience; the app works without it.
    return null;
  }
}

/**
 * After the Keychain item's recreation (keychain-item.mjs) cleared a Touch ID
 * or Without asking choice: says why those vaults ask for their passphrase and
 * how to turn the choice back on. Shown once, on the launch that cleared them.
 *
 * @param {{ existed: boolean, vaults: string[] | null }} cleared
 */
function showKeychainNotice(cleared) {
  const names = cleared.vaults;
  const which = names === null || names.length === 0
    ? "Vaults that were set to Touch ID or Without asking"
    : `${names.length === 1 ? "The vault" : "The vaults"} ${names.map(name => `\u201c${name}\u201d`).join(", ")}`;
  const options = {
    type: "info",
    message: "Touch ID and Without asking are off until you turn them on again",
    detail:
      "This version of BlindDrop removed the Keychain item that seals Touch ID and Without " +
      "asking passphrases, because an item made by an earlier version can keep that version's " +
      "wider access. A new one is made when you turn the choice back on. " +
      `${which} now ${names?.length === 1 ? "asks" : "ask"} for ` +
      "the passphrase. To turn Touch ID or Without asking back on, unlock the vault and choose " +
      "it in Settings \u2192 Vaults \u2192 Unlock. Your vaults and passphrases are unchanged.",
    buttons: ["OK"],
  };
  const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : null;
  void (parent === null ? dialog.showMessageBox(options) : dialog.showMessageBox(parent, options)).catch(() => undefined);
}

/** Show a static message and quit. Never reports the cause, which can carry the URL. */
function failStartup() {
  dialog.showErrorBox(APP_TITLE, START_FAILED_MESSAGE);
  app.quit();
}

/**
 * Close the owner interface exactly once. Resolves even when close fails, so a
 * failed shutdown cannot trap the app open.
 *
 * @returns {Promise<void>}
 */
function shutdown() {
  if (shutdownPromise === null) {
    applyIdleLock(false);
    if (updater !== null) {
      updater.stop();
      // Keep a no-op error listener on Electron's singleton autoUpdater so an
      // in-flight Squirrel failure during shutdown cannot raise an uncaught error.
      autoUpdater.on("error", () => {});
    }
    if (integrationRetryTimer !== null) {
      clearTimeout(integrationRetryTimer);
      integrationRetryTimer = null;
    }
    const session = ui;
    ui = null;
    shutdownPromise = (session === null ? Promise.resolve() : session.close()).catch(() => {
      console.error(SHUTDOWN_FAILED_LOG);
    });
  }
  return shutdownPromise;
}

/**
 * Lock vaults, close the owner runtime, destroy the tray, and mark shutdown
 * complete exactly once so `before-quit` lets termination proceed afterwards.
 *
 * @returns {Promise<void>}
 */
function prepareForQuit() {
  if (prepareQuitPromise === null) {
    prepareQuitPromise = shutdown().then(() => {
      shutdownComplete = true;
      if (tray !== null && !tray.isDestroyed()) {
        tray.destroy();
        tray = null;
      }
      if (process.platform !== "darwin") app.releaseSingleInstanceLock();
    });
  }
  return prepareQuitPromise;
}

/**
 * Shut down and lock every vault before handing off to Squirrel.Mac's
 * `quitAndInstall()` so `relaunchToInstallUpdate` sets
 * `launchAfterInstallation: YES` and relaunches the updated app. Because
 * `shutdownComplete` is already true when `quitAndInstall()` emits
 * `before-quit`, termination proceeds cleanly. If `quitAndInstall()` reports
 * an asynchronous error on `autoUpdater`, exit immediately rather than leaving
 * a headless process after `ui` and `tray` are torn down.
 */
async function quitAndInstallUpdate() {
  if (installingUpdate) return;
  installingUpdate = true;
  await prepareForQuit();
  autoUpdater.once("error", () => app.exit(0));
  try {
    autoUpdater.quitAndInstall();
  } catch {
    app.exit(0);
  }
}

/**
 * Stop the owner interface, then exit. The first `app.quit()` was cancelled so
 * cleanup could finish; do not re-enter that cancelled native quit flow. When
 * a macOS update was already downloaded and the user chose Later, Squirrel.Mac
 * has already submitted `ShipIt` with `launchAfterInstallation: NO` waiting on
 * kernel process exit (`DISPATCH_PROC_EXIT`), so `app.exit(0)` installs it on
 * Quit cleanly.
 *
 * @param {import("electron").Event | undefined} event
 */
function quit(event) {
  if (shutdownComplete) return;
  event?.preventDefault();
  if (installingUpdate || exitScheduled) return;
  exitScheduled = true;
  void prepareForQuit().then(() => {
    if (installingUpdate) return;
    app.exit(0);
  });
}

// On macOS LaunchServices enforces a single instance per bundle. On Linux and
// Windows, enforce one instance per userData directory so concurrent agent
// launches or desktop clicks reuse the running app instead of starting a second.
const gotSingleInstanceLock =
  STARTUP_REFUSAL === undefined && (process.platform === "darwin" || app.requestSingleInstanceLock());

if (STARTUP_REFUSAL !== undefined) {
  // Exiting: refused at the top of this module.
} else if (!gotSingleInstanceLock) {
  app.exit(0);
} else {
  if (process.platform !== "darwin") {
    app.on("second-instance", () => {
      showWindow();
    });
  }

  // Electron quits when the last window closes unless this event is handled.
  // BlindDrop stays resident with its owner runtime and menu-bar/tray item;
  // Quit is the only path that tears the runtime down.
  app.on("window-all-closed", () => {});

  app.on("activate", () => {
    showWindow();
  });

  app.on("before-quit", event => {
    quit(event);
  });

  app.whenReady().then(async () => {
    // Linux and Windows: no Hunspell dictionary download. Chromium's spell-check
    // service, created with the session, loads every dictionary on the
    // session's language list, downloading a missing one from Google at first
    // launch (seen on Linux); `spellcheck: false` and setSpellCheckerEnabled
    // leave the list as it is. An empty list loads none and turns the built-in
    // spell checker off. First, before anything is awaited: emptied after the
    // awaited setProxy below, the download request was already made (seen on
    // Linux, then dropped before any lookup). macOS uses its own spell checker
    // and downloads nothing (the call is a no-op there), so it is left as it was.
    if (process.platform !== "darwin") electronSession.defaultSession.setSpellCheckerLanguages([]);
    // The owner windows use the default session and load only the owner page
    // on loopback, which carries the owner token, typed passphrases and secret
    // values in plain HTTP. A proxy, whether from the system's settings or, on
    // Linux, from variables such as http_proxy that a starting program can
    // set, must never see it, so the session connects directly. Nothing else
    // uses this session: the page's policy loads nothing from elsewhere, the
    // runtime's requests go through Node.js, and updates through
    // Squirrel.Mac, which uses the system's network stack.
    try {
      await electronSession.defaultSession.setProxy({ mode: "direct" });
    } catch {
      failStartup();
      return;
    }
    nativeTheme.on("updated", refreshNativeAppearance);
    const requestedVaultPath = parseVaultPath(process.argv);
    if (requestedVaultPath === null) {
      failStartup();
      return;
    }

    let startOwnerUi;
    let defaultVaultPath;
    let readSettings;
    let recreateKeychainItem;
    try {
      ({ startOwnerUi } = await import("blinddrop/dist/ui.js"));
      ({ defaultVaultPath } = await import("blinddrop/dist/vault.js"));
      ({ readSettings, syncLinuxAutostart } = await import("blinddrop/dist/owner-files.js"));
      ({ recreateKeychainItem } = await import("./keychain-item.mjs"));
    } catch {
      failStartup();
      return;
    }

    let vaultPath;
    try {
      const defaultPath = defaultVaultPath();
      configDir = dirname(defaultPath);
      vaultPath =
        requestedVaultPath ??
        recordedVaultPath(join(configDir, SETTINGS_FILE)) ??
        defaultPath;
    } catch {
      failStartup();
      return;
    }

    // Before anything reaches safeStorage. Not with --use-mock-keychain, under
    // which safeStorage uses no Keychain item, and not when HOME is not the
    // account's home folder (OTHER_HOME): Electron's userData folder does not
    // follow HOME on macOS while `security`'s keychain search list does, so an
    // overridden HOME would miss the real login keychain and still write the
    // one-time record in the real account's data folder. Skipping leaves no
    // record so a normal launch still runs the step. The record goes in
    // Electron's own data folder, not the configuration folder, where Restore
    // Setup refuses a file it does not expect; the development and public
    // builds share that data folder and the Keychain item.
    let keychainStep = null;
    if (process.platform === "darwin" && !MOCK_KEYCHAIN && !OTHER_HOME) {
      try {
        const step = recreateKeychainItem({
          configDir,
          recordDir: app.getPath("userData"),
          executable: process.execPath,
          service: `${app.getName()} Safe Storage`,
        });
        if (step !== null) {
          const current = { settled: false };
          keychainItem = current;
          keychainStep = step.catch(() => null).finally(() => { current.settled = true; });
        }
      } catch {
        // Never blocks startup; nothing changed, and the next launch tries again.
        keychainItem = null;
      }
    }

    try {
      ui = await startOwnerUi({
        vaultPath,
        startupVaultPath: requestedVaultPath ?? undefined,
        onUnlockRequested: handleUnlockRequest,
        // An agent asked for a missing connection: come forward exactly as for
        // an unlock request; the page then opens the form. Before the launch
        // window exists, the launch window reads the request from its first
        // state and the launch brings it forward; the check keeps a connection
        // request from setting `unlockRequestedAtLaunch`.
        onConnectionRequested: () => {
          if (ui !== null && mainWindowLoad !== null) showUnlockRequest();
          else connectionRequestedAtLaunch = true;
        },
        // An agent's call unlocked a Without asking vault with no window.
        onUnlocked: () => {
          refreshLockRequiredMenuItems();
          refreshWindows();
        },
        quickUnlock: {
          // Asked only before sealing (Settings → Vaults → Unlock).
          isEncryptionAvailable: () => !SEALING_REFUSED && isEncryptionAvailable(),
          encryptString: plainText => {
            if (SEALING_REFUSED || !isEncryptionAvailable()) throw new Error("Encryption is not available.");
            return safeStorage.encryptString(plainText);
          },
          decryptString: encrypted => {
            if (!isEncryptionAvailable()) throw new Error("Encryption is not available.");
            return safeStorage.decryptString(encrypted);
          },
          // No touch while the Keychain step runs: its entry could not be unsealed.
          canPromptTouchID: () => !keychainStepPending() && canPromptTouchID(),
          promptTouchID,
        },
      });
    } catch {
      failStartup();
      return;
    }

    // Quit from the page stops the server; the app follows it.
    void ui.closed.then(() => quit(undefined));

    try {
      const settings = readSettings(configDir);
      integrations = createIntegrationManager({
        configDir,
        pluginRoot: PLUGIN_ROOT,
        executablePath: process.execPath,
        agentScript: AGENT_SCRIPT,
      });
      // Host CLIs run in the background; a slow host never delays the window.
      refreshIntegrations();
      updater = initUpdater();
      registerBridge();
      await applySettings(settings);
      buildMenu();
      createTray();
      // The page decides which screen to show and calls `setScreen` for its size.
      await createMainWindow(false, true);
      // `ui` is null if the app began quitting while the window loaded.
      const launchRequest = unlockRequestedAtLaunch && ui !== null ? ui.unlockRequest() : null;
      if (launchRequest !== null) {
        // If Touch ID or Without asking satisfies the launch unlock silently,
        // `handleUnlockRequest` refreshes without focusing; bring the window
        // forward afterwards when a connection request also arrived at launch.
        void handleUnlockRequest(launchRequest).then(() => {
          if (connectionRequestedAtLaunch && ui !== null && ui.unlockRequest() === null) {
            showUnlockRequest();
          }
        });
      } else if (connectionRequestedAtLaunch && ui !== null) {
        showUnlockRequest();
      }
    } catch {
      failStartup();
      return;
    }
    // Once the Keychain step has cleared the choices: the windows reload them.
    if (keychainStep !== null) {
      void keychainStep.then(cleared => {
        if (ui === null || cleared === null || !cleared.existed) return;
        refreshWindows();
        showKeychainNotice(cleared);
      });
    }
    if (ui !== null) updater?.start();
  });
}
