import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  buildLaunchEnv,
  resolveAppTarget,
} from "../dist/agent.js";
import { BlindDropError } from "../dist/errors.js";
import {
  linuxAutostartPath,
  syncLinuxAutostart,
} from "../dist/owner-files.js";
import { createIntegrationManager } from "../desktop/integrations.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");

test("resolveAppTarget detects packaged macOS, Linux, and Windows apps and rejects unpackaged layouts", () => {
  // macOS
  assert.equal(
    resolveAppTarget(
      "/Applications/My BlindDrop.app/Contents/Resources/app.asar/node_modules/blinddrop/dist/cli.js",
      "/Applications/My BlindDrop.app/Contents/MacOS/BlindDrop",
      "darwin",
    ),
    "/Applications/My BlindDrop.app",
  );
  assert.equal(
    resolveAppTarget(
      "/usr/local/lib/node_modules/blinddrop/dist/cli.js",
      "/usr/local/bin/node",
      "darwin",
    ),
    undefined,
  );

  // Linux (.deb installed under /usr/lib/blinddrop and portable folder with spaces)
  assert.equal(
    resolveAppTarget(
      "/usr/lib/blinddrop/resources/app.asar/node_modules/blinddrop/dist/cli.js",
      "/usr/lib/blinddrop/BlindDrop",
      "linux",
    ),
    "/usr/lib/blinddrop/BlindDrop",
  );
  assert.equal(
    resolveAppTarget(
      "/opt/My Apps/BlindDrop/resources/app.asar/node_modules/blinddrop/dist/cli.js",
      "/opt/My Apps/BlindDrop/BlindDrop",
      "linux",
    ),
    "/opt/My Apps/BlindDrop/BlindDrop",
  );
  assert.equal(
    resolveAppTarget(
      "/usr/lib/blinddrop/resources/app.asar/node_modules/blinddrop/dist/cli.js",
      "/usr/bin/node",
      "linux",
    ),
    undefined,
  );

  // Windows (spaces, case-insensitivity, forward slashes, drive root, non-.exe rejection)
  assert.equal(
    resolveAppTarget(
      "C:\\Program Files\\BlindDrop\\resources\\app.asar\\node_modules\\blinddrop\\dist\\cli.js",
      "C:\\Program Files\\BlindDrop\\BlindDrop.exe",
      "win32",
    ),
    "C:\\Program Files\\BlindDrop\\BlindDrop.exe",
  );
  assert.equal(
    resolveAppTarget(
      "c:/program files/blinddrop/resources/app.asar/node_modules/blinddrop/dist/cli.js",
      "C:\\Program Files\\BlindDrop\\BlindDrop.EXE",
      "win32",
    ),
    "C:\\Program Files\\BlindDrop\\BlindDrop.EXE",
  );
  assert.equal(
    resolveAppTarget(
      "C:\\resources\\app.asar\\node_modules\\blinddrop\\dist\\cli.js",
      "C:\\BlindDrop.exe",
      "win32",
    ),
    "C:\\BlindDrop.exe",
  );
  assert.equal(
    resolveAppTarget(
      "\\\\fileserver\\share\\resources\\app.asar\\node_modules\\blinddrop\\dist\\cli.js",
      "\\\\fileserver\\share\\BlindDrop.exe",
      "win32",
    ),
    "\\\\fileserver\\share\\BlindDrop.exe",
  );
  assert.equal(
    resolveAppTarget(
      "C:\\Program Files\\BlindDrop\\resources\\app.asar\\node_modules\\blinddrop\\dist\\cli.js",
      "C:\\Program Files\\BlindDrop\\BlindDrop.cmd",
      "win32",
    ),
    undefined,
  );
  assert.equal(
    resolveAppTarget(
      "C:\\Program Files\\BlindDrop\\resources\\app.asar\\node_modules\\blinddrop\\dist\\cli.js",
      "C:\\Other\\BlindDrop.exe",
      "win32",
    ),
    undefined,
  );
});

test("buildLaunchEnv strips ELECTRON_RUN_AS_NODE and agent vars while preserving desktop session vars", () => {
  const dirty = {
    ELECTRON_RUN_AS_NODE: "1",
    Electron_Run_As_Node: "1",
    CLAUDECODE: "1",
    ANTHROPIC_API_KEY: "secret-should-never-pass",
    HOME: "/tmp/test-home",
    PATH: "/usr/local/bin:/usr/bin",
    DISPLAY: ":99",
    WAYLAND_DISPLAY: "wayland-0",
    XDG_RUNTIME_DIR: "/run/user/1000",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    XAUTHORITY: "/tmp/test-home/.Xauthority",
    XDG_CONFIG_HOME: "/tmp/test-home/.config",
    SystemRoot: "C:\\Windows",
    USERPROFILE: "C:\\Users\\Alice",
    APPDATA: "C:\\Users\\Alice\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local",
    TEMP: "C:\\Users\\Alice\\AppData\\Local\\Temp",
    ComSpec: "C:\\Windows\\System32\\cmd.exe",
    Path: "C:\\Windows\\System32",
  };

  const darwinEnv = buildLaunchEnv("darwin", dirty, "/fallback");
  assert.deepEqual(darwinEnv, { PATH: dirty.PATH, HOME: dirty.HOME });

  const linuxEnv = buildLaunchEnv("linux", dirty, "/fallback");
  assert.equal(linuxEnv.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(linuxEnv.CLAUDECODE, undefined);
  assert.equal(linuxEnv.ANTHROPIC_API_KEY, undefined);
  assert.equal(linuxEnv.DISPLAY, ":99");
  assert.equal(linuxEnv.WAYLAND_DISPLAY, "wayland-0");
  assert.equal(linuxEnv.XDG_RUNTIME_DIR, "/run/user/1000");
  assert.equal(linuxEnv.DBUS_SESSION_BUS_ADDRESS, "unix:path=/run/user/1000/bus");
  assert.equal(linuxEnv.XAUTHORITY, "/tmp/test-home/.Xauthority");
  assert.equal(linuxEnv.XDG_CONFIG_HOME, "/tmp/test-home/.config");
  assert.equal(linuxEnv.HOME, "/tmp/test-home");
  assert.equal(linuxEnv.ELECTRON_DISABLE_SANDBOX, undefined);
  assert.equal(
    buildLaunchEnv("linux", { ...dirty, ELECTRON_DISABLE_SANDBOX: "1" }, "/fallback")
      .ELECTRON_DISABLE_SANDBOX,
    "1",
  );
  assert.equal(
    buildLaunchEnv("linux", { ...dirty, ELECTRON_DISABLE_SANDBOX: "yes" }, "/fallback")
      .ELECTRON_DISABLE_SANDBOX,
    undefined,
  );

  const winEnv = buildLaunchEnv("win32", dirty, "C:\\Users\\Fallback");
  assert.equal(winEnv.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(winEnv.Electron_Run_As_Node, undefined);
  assert.equal(winEnv.CLAUDECODE, undefined);
  assert.equal(winEnv.ANTHROPIC_API_KEY, undefined);
  assert.equal(winEnv.DISPLAY, undefined);
  assert.equal(winEnv.SystemRoot, "C:\\Windows");
  assert.equal(winEnv.USERPROFILE, "C:\\Users\\Alice");
  assert.equal(winEnv.APPDATA, "C:\\Users\\Alice\\AppData\\Roaming");
  assert.equal(winEnv.LOCALAPPDATA, "C:\\Users\\Alice\\AppData\\Local");
  assert.equal(winEnv.TEMP, "C:\\Users\\Alice\\AppData\\Local\\Temp");
  assert.equal(winEnv.ComSpec, "C:\\Windows\\System32\\cmd.exe");
  assert.ok(winEnv.PATH);
});

test("IntegrationManager finds a fresh Grok Build CLI on PATH, installs it, and honors binaryOverrides.grok", async () => {
  const root = mkdtempSync(join(tmpdir(), "blinddrop-xplat-grok-"));
  try {
    // Fresh Grok Build detection works before ~/.cursor exists and honors binaryOverrides.grok.
    const grokHome = join(root, "grok-home");
    const grokBinDir = join(root, "grok-bin");
    const grokCli = join(grokBinDir, "grok-build");
    mkdirSync(grokHome, { recursive: true });
    mkdirSync(grokBinDir, { recursive: true });
    writeFileSync(grokCli, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const grokManager = createIntegrationManager({
      configDir: join(root, "grok-config"),
      pluginRoot: join(REPO_ROOT, "plugin"),
      executablePath: "/usr/lib/blinddrop/BlindDrop",
      agentScript: "/usr/lib/blinddrop/resources/app.asar/node_modules/blinddrop/dist/cli.js",
      homeDir: grokHome,
      environment: { PATH: grokBinDir },
      platform: "linux",
    });
    assert.equal(await grokManager.findHost("grok"), grokCli);
    const grokStatus = await grokManager.status("grok");
    assert.equal(grokStatus.state, "not-installed");
    assert.equal(grokStatus.actions.install, true);
    const installed = await grokManager.manageIntegration({ host: "grok", action: "install" });
    assert.equal(installed.ok, true);
    assert.equal(installed.status.state, "current");
    assert.equal(
      existsSync(join(grokHome, ".cursor", "plugins", "local", "blinddrop", ".cursor-plugin", "plugin.json")),
      true,
    );
    const hiddenGrokManager = createIntegrationManager({
      configDir: join(root, "grok-config"),
      pluginRoot: join(REPO_ROOT, "plugin"),
      executablePath: "/usr/lib/blinddrop/BlindDrop",
      agentScript: "/usr/lib/blinddrop/resources/app.asar/node_modules/blinddrop/dist/cli.js",
      homeDir: grokHome,
      environment: { PATH: grokBinDir },
      binaryOverrides: { grok: null },
      platform: "linux",
    });
    assert.equal(await hiddenGrokManager.findHost("grok"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("syncLinuxAutostart writes, escapes, respects XDG_CONFIG_HOME, and removes .desktop entries", () => {
  const root = mkdtempSync(join(tmpdir(), "blinddrop-autostart-"));
  try {
    const home = join(root, "home");
    const defaultPath = linuxAutostartPath({ HOME: home }, home);
    assert.equal(defaultPath, join(home, ".config", "autostart", "blinddrop.desktop"));

    // Disabling when absent does not create any directory.
    syncLinuxAutostart(false, "/usr/lib/blinddrop/BlindDrop", { HOME: home }, home);
    assert.equal(existsSync(join(home, ".config", "autostart")), false);

    // Enabling writes a valid Desktop Entry with spaces & % escaped cleanly.
    const written = syncLinuxAutostart(
      true,
      "/opt/My Apps/100% BlindDrop/BlindDrop",
      { HOME: home },
      home,
    );
    assert.equal(written, defaultPath);
    const contents = readFileSync(written, "utf8");
    assert.ok(contents.includes("[Desktop Entry]\n"));
    assert.ok(contents.includes('Exec="/opt/My Apps/100%% BlindDrop/BlindDrop"\n'));
    assert.ok(contents.includes("X-GNOME-Autostart-enabled=true\n"));

    // Freedesktop spec double-escaping for \, ", `, and $ inside quoted Exec values.
    syncLinuxAutostart(
      true,
      '/opt/a\\b/my$app/`test`/"quoted"/BlindDrop',
      { HOME: home },
      home,
    );
    const escapedContents = readFileSync(written, "utf8");
    assert.ok(
      escapedContents.includes(
        'Exec="/opt/a\\\\\\\\b/my\\\\$app/\\\\`test\\\\`/\\\\"quoted\\\\"/BlindDrop"\n',
      ),
    );

    // Calling syncLinuxAutostart again with identical inputs is a no-op (no unnecessary rewrite).
    const beforeStat = statSync(written);
    syncLinuxAutostart(
      true,
      '/opt/a\\b/my$app/`test`/"quoted"/BlindDrop',
      { HOME: home },
      home,
    );
    const afterStat = statSync(written);
    assert.equal(afterStat.ino, beforeStat.ino);
    assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);

    // Disabling removes the file cleanly.
    syncLinuxAutostart(false, "/usr/lib/blinddrop/BlindDrop", { HOME: home }, home);
    assert.equal(existsSync(written), false);

    // XDG_CONFIG_HOME override (absolute path) vs ignored relative XDG_CONFIG_HOME.
    const xdgDir = join(root, "xdg-cfg");
    assert.equal(
      linuxAutostartPath({ HOME: home, XDG_CONFIG_HOME: xdgDir }, home),
      join(xdgDir, "autostart", "blinddrop.desktop"),
    );
    assert.equal(
      linuxAutostartPath({ HOME: home, XDG_CONFIG_HOME: "relative/config" }, home),
      defaultPath,
    );

    // Control characters / newlines are rejected so extra .desktop keys cannot be injected.
    assert.throws(
      () => syncLinuxAutostart(true, "/usr/bin/BlindDrop\nHidden=true", { HOME: home }, home),
      (error) => error instanceof BlindDropError && error.code === "INVALID_INPUT",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
