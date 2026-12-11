import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildReleasesFeed,
  CHECK_INTERVAL_MS,
  createUpdater,
  parseGitHubRepository,
  readAutoUpdatePref,
  releasesFeedFile,
  releasesFeedUrl,
  STARTUP_DELAY_MS,
  UPDATER_PREFS_FILE,
  writeAutoUpdatePref,
} from "../desktop/updater.mjs";

function createFakeAutoUpdater() {
  const emitter = new EventEmitter();
  const calls = { setFeedURL: [], checkForUpdates: 0, quitAndInstall: 0 };
  return Object.assign(emitter, {
    calls,
    setFeedURL(options) {
      calls.setFeedURL.push(options);
    },
    checkForUpdates() {
      calls.checkForUpdates += 1;
    },
    quitAndInstall() {
      calls.quitAndInstall += 1;
    },
  });
}

function createFakeTimers() {
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  return {
    timeouts,
    intervals,
    setTimeoutFn(fn, delay) {
      const id = nextId++;
      const handle = {
        id,
        fn() {
          timeouts.delete(id);
          return fn();
        },
        delay,
        unrefCount: 0,
        unref() { this.unrefCount += 1; return this; },
      };
      timeouts.set(id, handle);
      return handle;
    },
    clearTimeoutFn(handle) {
      if (handle) timeouts.delete(handle.id);
    },
    setIntervalFn(fn, delay) {
      const id = nextId++;
      const handle = { id, fn, delay, unrefCount: 0, unref() { this.unrefCount += 1; return this; } };
      intervals.set(id, handle);
      return handle;
    },
    clearIntervalFn(handle) {
      if (handle) intervals.delete(handle.id);
    },
  };
}

test("parseGitHubRepository and releasesFeedUrl validate GitHub repository formats and arch-qualified feed URLs", () => {
  const validCases = [
    "IluvatarLabs/blinddrop",
    "https://github.com/IluvatarLabs/blinddrop",
    "https://github.com/IluvatarLabs/blinddrop/",
    "https://github.com/IluvatarLabs/blinddrop.git",
    "git+https://github.com/IluvatarLabs/blinddrop.git",
    "github:IluvatarLabs/blinddrop",
    "git@github.com:IluvatarLabs/blinddrop.git",
    { type: "git", url: "git+https://github.com/IluvatarLabs/blinddrop.git" },
  ];
  for (const input of validCases) {
    assert.equal(parseGitHubRepository(input), "IluvatarLabs/blinddrop");
  }

  const invalidCases = [
    undefined,
    null,
    "",
    42,
    {},
    "IluvatarLabs",
    "IluvatarLabs/blinddrop/extra",
    "../blinddrop",
    "IluvatarLabs/..",
    "IluvatarLabs/.git",
    "evil.example/repo",
    "-badowner/repo",
    "badowner-/repo",
    "http://github.com/IluvatarLabs/blinddrop",
    "https://evil.example/IluvatarLabs/blinddrop",
    "https://user:pass@github.com/IluvatarLabs/blinddrop",
    "https://github.com:8443/IluvatarLabs/blinddrop",
    "https://github.com/IluvatarLabs/blinddrop?token=secret",
    "https://github.com/IluvatarLabs/blinddrop#frag",
  ];
  for (const input of invalidCases) {
    assert.equal(parseGitHubRepository(input), null, `expected null for ${JSON.stringify(input)}`);
  }

  assert.equal(releasesFeedFile("arm64"), "RELEASES-darwin-arm64.json");
  assert.equal(releasesFeedFile("x64"), "RELEASES-darwin-x64.json");
  assert.equal(
    releasesFeedUrl({ type: "git", url: "git+https://github.com/IluvatarLabs/blinddrop.git" }, "arm64"),
    "https://github.com/IluvatarLabs/blinddrop/releases/latest/download/RELEASES-darwin-arm64.json",
  );
  assert.equal(
    releasesFeedUrl("IluvatarLabs/blinddrop", "x64"),
    "https://github.com/IluvatarLabs/blinddrop/releases/latest/download/RELEASES-darwin-x64.json",
  );
  assert.equal(releasesFeedUrl("IluvatarLabs/blinddrop", "../arm64"), null);
});

test("buildReleasesFeed generates Squirrel.Mac serverType json schema with arch-specific zip URL", () => {
  const sha256 = "A".repeat(64);
  const feed = buildReleasesFeed({
    repository: { type: "git", url: "git+https://github.com/IluvatarLabs/blinddrop.git" },
    version: "0.8.0",
    arch: "arm64",
    sha256,
    size: 123_456_789,
    pubDate: "2026-12-09T03:00:00Z",
  });

  assert.deepEqual(feed, {
    currentRelease: "0.8.0",
    releases: [
      {
        version: "0.8.0",
        updateTo: {
          version: "0.8.0",
          pub_date: "2026-12-09T03:00:00Z",
          name: "0.8.0",
          url: "https://github.com/IluvatarLabs/blinddrop/releases/download/v0.8.0/BlindDrop-darwin-arm64-0.8.0.zip",
          sha256: "a".repeat(64),
          size: 123_456_789,
        },
      },
    ],
  });

  assert.throws(() => buildReleasesFeed({ repository: "https://evil.example/a/b", version: "0.8.0", arch: "arm64", sha256, size: 1 }));
  assert.throws(() => buildReleasesFeed({ repository: "IluvatarLabs/blinddrop", version: "0.8.0", arch: "arm64", sha256: "not-hex", size: 1 }));
  assert.throws(() => buildReleasesFeed({ repository: "IluvatarLabs/blinddrop", version: "0.8.0", arch: "arm64", sha256, size: 0 }));
});

test("createUpdater stays inactive on unpackaged, no-repo, non-darwin, or setFeedURL failure", async t => {
  const dir = await mkdtemp(join(tmpdir(), "blinddrop-updater-gate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const cases = [
    { platform: "darwin", isPackaged: false, repository: "IluvatarLabs/blinddrop" },
    { platform: "darwin", isPackaged: true, repository: undefined },
    { platform: "darwin", isPackaged: true, repository: "https://evil.example/a/b" },
    { platform: "linux", isPackaged: true, repository: "IluvatarLabs/blinddrop" },
    { platform: "win32", isPackaged: true, repository: "IluvatarLabs/blinddrop" },
  ];

  for (const cfg of cases) {
    const autoUpdater = createFakeAutoUpdater();
    const updater = createUpdater({
      ...cfg,
      arch: "arm64",
      currentVersion: "0.8.0",
      userDataDir: dir,
      autoUpdater,
      showDialog: async () => ({ response: 0 }),
    });
    assert.equal(updater, null);
    assert.equal(autoUpdater.calls.setFeedURL.length, 0);
    assert.equal(autoUpdater.calls.checkForUpdates, 0);
  }

  // setFeedURL throwing (for example, translocated/read-only app) fails cleanly.
  const failing = createFakeAutoUpdater();
  failing.setFeedURL = () => { throw new Error("read-only volume"); };
  const logs = [];
  const updater = createUpdater({
    platform: "darwin",
    arch: "arm64",
    isPackaged: true,
    repository: "IluvatarLabs/blinddrop",
    currentVersion: "0.8.0",
    userDataDir: dir,
    autoUpdater: failing,
    showDialog: async () => ({ response: 0 }),
    log: line => logs.push(line),
  });
  assert.equal(updater, null);
  assert.equal(logs.length, 1);
});

test("autoUpdate preference defaults to true, persists atomically at mode 0600, and governs background checks", async t => {
  const dir = await mkdtemp(join(tmpdir(), "blinddrop-updater-prefs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const prefsPath = join(dir, UPDATER_PREFS_FILE);

  // Absent -> true; corrupt JSON -> true.
  assert.equal(readAutoUpdatePref(prefsPath), true);
  await writeFile(prefsPath, "{not-json", "utf8");
  assert.equal(readAutoUpdatePref(prefsPath), true);

  writeAutoUpdatePref(prefsPath, false);
  const mode = (await stat(prefsPath)).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.deepEqual(JSON.parse(await readFile(prefsPath, "utf8")), { autoUpdate: false });
  assert.deepEqual(await readdir(dir), [UPDATER_PREFS_FILE]);

  // Launch with autoUpdate === false: zero timers, zero background requests.
  const autoUpdater = createFakeAutoUpdater();
  const timers = createFakeTimers();
  let clock = 1_000_000;
  const dialogs = [];
  const updater = createUpdater({
    platform: "darwin",
    arch: "arm64",
    isPackaged: true,
    repository: { type: "git", url: "git+https://github.com/IluvatarLabs/blinddrop.git" },
    currentVersion: "0.8.0",
    userDataDir: dir,
    autoUpdater,
    showDialog: async options => { dialogs.push(options); return { response: 0 }; },
    ...timers,
    now: () => clock,
  });
  assert.ok(updater);
  assert.deepEqual(autoUpdater.calls.setFeedURL, [{
    url: "https://github.com/IluvatarLabs/blinddrop/releases/latest/download/RELEASES-darwin-arm64.json",
    serverType: "json",
  }]);
  assert.deepEqual(updater.getSettings(), { available: true, autoUpdate: false });

  updater.start();
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 0);
  assert.equal(autoUpdater.calls.checkForUpdates, 0);

  // Turning autoUpdate ON (never checked yet) schedules startup check + daily 24h interval, both unref'd.
  assert.deepEqual(updater.setAutoUpdate(true), { available: true, autoUpdate: true });
  assert.equal(readAutoUpdatePref(prefsPath), true);
  assert.equal(timers.timeouts.size, 1);
  assert.equal(timers.intervals.size, 1);
  const [startup] = [...timers.timeouts.values()];
  const [daily] = [...timers.intervals.values()];
  assert.equal(startup.delay, STARTUP_DELAY_MS);
  assert.equal(startup.unrefCount, 1);
  assert.equal(daily.delay, CHECK_INTERVAL_MS);
  assert.equal(daily.unrefCount, 1);

  // Fire startup background check -> up-to-date stays completely silent.
  startup.fn();
  assert.equal(autoUpdater.calls.checkForUpdates, 1);
  assert.equal(updater.status, "checking");
  assert.equal(updater.canCheck, false);
  autoUpdater.emit("update-not-available");
  assert.equal(updater.status, "idle");
  assert.equal(updater.canCheck, true);
  assert.equal(dialogs.length, 0);

  // Background error also stays completely silent.
  clock += CHECK_INTERVAL_MS;
  daily.fn();
  assert.equal(autoUpdater.calls.checkForUpdates, 2);
  autoUpdater.emit("error", new Error("offline"));
  assert.equal(updater.status, "idle");
  assert.equal(dialogs.length, 0);

  // Toggling OFF cancels timers; toggling back ON shortly after (<24h) arms daily interval without immediate re-check.
  updater.setAutoUpdate(false);
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 0);
  clock += 60_000;
  updater.setAutoUpdate(true);
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 1);

  // Toggling OFF, waiting >24h, toggling ON schedules both startup check and daily interval.
  updater.setAutoUpdate(false);
  clock += CHECK_INTERVAL_MS + 1;
  updater.setAutoUpdate(true);
  assert.equal(timers.timeouts.size, 1);
  assert.equal(timers.intervals.size, 1);

  updater.stop();
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 0);
});

test("manual Check for Updates, double-download guard, Restart vs Later, and clean stop()", async t => {
  const dir = await mkdtemp(join(tmpdir(), "blinddrop-updater-flow-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const autoUpdater = createFakeAutoUpdater();
  const timers = createFakeTimers();
  const states = [];
  const dialogs = [];
  let nextResponse = 0;
  let quitAndInstallCount = 0;

  const updater = createUpdater({
    platform: "darwin",
    arch: "arm64",
    isPackaged: true,
    repository: "IluvatarLabs/blinddrop",
    currentVersion: "0.7.1",
    userDataDir: dir,
    autoUpdater,
    showDialog: async options => {
      dialogs.push(options);
      return { response: nextResponse };
    },
    quitAndInstall: async () => {
      quitAndInstallCount += 1;
    },
    onStateChange: state => states.push(state),
    ...timers,
  });
  assert.ok(updater);

  // Works even when autoUpdate is OFF.
  updater.setAutoUpdate(false);
  updater.start();
  assert.equal(timers.timeouts.size, 0);

  // Manual check -> up to date.
  updater.checkForUpdates();
  assert.equal(autoUpdater.calls.checkForUpdates, 1);
  assert.equal(updater.canCheck, false);
  // Second check while checking is ignored (double-download guard).
  updater.checkForUpdates();
  assert.equal(autoUpdater.calls.checkForUpdates, 1);

  autoUpdater.emit("update-not-available");
  assert.equal(updater.status, "idle");
  assert.equal(updater.canCheck, true);
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].message, "You\u2019re up to date");
  assert.match(dialogs[0].detail, /BlindDrop 0\.7\.1/);
  // Late async KVO events after update-not-available must not strand status.
  autoUpdater.emit("checking-for-update");
  autoUpdater.emit("update-available");
  assert.equal(updater.status, "idle");
  assert.equal(updater.canCheck, true);

  // Manual check -> sanitized error dialog (strips credentials with `@`, queries on any scheme, file:// URLs, POSIX paths, stack lines).
  updater.checkForUpdates();
  assert.equal(autoUpdater.calls.checkForUpdates, 2);
  const macUserPath = ["", "Users", "alice", "Library", "Caches", "ShipIt", "update.zip"].join("/");
  const linuxUserPath = ["", "home", "bob", ".cache", "update.zip"].join("/");
  autoUpdater.emit(
    "error",
    new Error(
      `GET https://user:p@ss@github.com/IluvatarLabs/blinddrop?token=abc#frag and custom://a:b@c@host.example/x?k=1 failed at file://${macUserPath} ${linuxUserPath} and /Applications/BlindDrop.app/Contents/MacOS/BlindDrop (/private/var/folders/x/T/tmp)\n    at secretStack (/internal/path.js:1:1)`,
    ),
  );
  assert.equal(updater.status, "idle");
  assert.equal(dialogs.length, 2);
  assert.equal(dialogs[1].message, "Could not check for updates");
  assert.equal(dialogs[1].detail.includes("p@ss"), false);
  assert.equal(dialogs[1].detail.includes("user:"), false);
  assert.equal(dialogs[1].detail.includes("b@c"), false);
  assert.equal(dialogs[1].detail.includes("token=abc"), false);
  assert.equal(dialogs[1].detail.includes("k=1"), false);
  assert.equal(dialogs[1].detail.includes("#frag"), false);
  assert.equal(dialogs[1].detail.includes("alice"), false);
  assert.equal(dialogs[1].detail.includes("bob"), false);
  assert.equal(dialogs[1].detail.includes("/Applications/"), false);
  assert.equal(dialogs[1].detail.includes("/private/var/"), false);
  assert.equal(dialogs[1].detail.includes("secretStack"), false);
  assert.equal(dialogs[1].detail.includes("[local path]"), true);

  // Late async KVO checking-for-update / update-available after returning to idle must not strand status.
  autoUpdater.emit("checking-for-update");
  assert.equal(updater.status, "idle");
  assert.equal(updater.canCheck, true);
  autoUpdater.emit("update-available");
  assert.equal(updater.status, "idle");
  assert.equal(updater.canCheck, true);

  // Turn autoUpdate ON, start downloading, verify double-download guard during downloading, then download completes.
  updater.setAutoUpdate(true);
  updater.checkForUpdates();
  assert.equal(autoUpdater.calls.checkForUpdates, 3);
  autoUpdater.emit("update-available");
  assert.equal(updater.status, "downloading");
  assert.equal(updater.canCheck, false);
  updater.checkForUpdates();
  assert.equal(autoUpdater.calls.checkForUpdates, 3);

  // User chooses "Later" (response 1).
  nextResponse = 1;
  autoUpdater.emit("update-downloaded", {}, "", "0.8.0");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updater.status, "downloaded");
  assert.equal(updater.canCheck, true);
  // Timers were cancelled once downloaded.
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 0);
  assert.equal(dialogs.length, 3);
  assert.equal(dialogs[2].message, "BlindDrop 0.8.0 is ready to install");
  assert.deepEqual(dialogs[2].buttons, ["Restart to Update", "Later"]);
  assert.equal(quitAndInstallCount, 0);

  // Clicking Check for Updates… again while downloaded immediately reopens Restart prompt WITHOUT calling checkForUpdates().
  nextResponse = 0;
  updater.checkForUpdates();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(autoUpdater.calls.checkForUpdates, 3, "must never download an already-downloaded update twice");
  assert.equal(dialogs.length, 4);
  assert.equal(dialogs[3].message, "BlindDrop 0.8.0 is ready to install");
  assert.equal(quitAndInstallCount, 1);

  // stop() cleans up listeners/timers while keeping status intact.
  updater.stop();
  assert.equal(updater.status, "downloaded");
  assert.equal(autoUpdater.listenerCount("update-downloaded"), 0);
  assert.equal(autoUpdater.listenerCount("error"), 0);
  assert.ok(states.some(s => s.status === "checking" && s.canCheck === false));
  assert.ok(states.some(s => s.status === "downloading" && s.canCheck === false));
  assert.ok(states.some(s => s.status === "downloaded" && s.canCheck === true));
});

test("synchronous checkForUpdates throw recovers to idle; manual notifies, background stays silent", async t => {
  const dir = await mkdtemp(join(tmpdir(), "blinddrop-updater-throw-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const autoUpdater = createFakeAutoUpdater();
  autoUpdater.checkForUpdates = () => { throw new Error("Cannot update from read-only volume"); };
  const timers = createFakeTimers();
  const dialogs = [];
  const updater = createUpdater({
    platform: "darwin",
    arch: "arm64",
    isPackaged: true,
    repository: "IluvatarLabs/blinddrop",
    currentVersion: "0.8.0",
    userDataDir: dir,
    autoUpdater,
    showDialog: async options => { dialogs.push(options); return { response: 0 }; },
    ...timers,
  });
  assert.ok(updater);

  updater.start();
  const [startup] = [...timers.timeouts.values()];
  startup.fn();
  assert.equal(updater.status, "idle");
  assert.equal(updater.canCheck, true);
  assert.equal(dialogs.length, 0);

  updater.checkForUpdates();
  assert.equal(updater.status, "idle");
  assert.equal(updater.canCheck, true);
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].message, "Could not check for updates");
  assert.match(dialogs[0].detail, /read-only volume/);

  updater.stop();
});

test("Restart prompt never stacks duplicates and quitAndInstall runs shutdown before native quitAndInstall", async t => {
  const dir = await mkdtemp(join(tmpdir(), "blinddrop-updater-restart-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const autoUpdater = createFakeAutoUpdater();
  const timers = createFakeTimers();
  let resolveDialog;
  let dialogCount = 0;
  const order = [];

  const updater = createUpdater({
    platform: "darwin",
    arch: "arm64",
    isPackaged: true,
    repository: "IluvatarLabs/blinddrop",
    currentVersion: "0.7.1",
    userDataDir: dir,
    autoUpdater,
    showDialog: () => {
      dialogCount += 1;
      return new Promise(resolve => { resolveDialog = resolve; });
    },
    quitAndInstall: async () => {
      order.push("prepare-shutdown");
      updater.stop();
      // Mirror main.mjs: keep an error listener attached during shutdown & relaunch.
      autoUpdater.on("error", () => {});
      assert.equal(updater.status, "downloaded");
      order.push("native-quit-and-install");
      autoUpdater.quitAndInstall();
    },
    ...timers,
  });
  assert.ok(updater);

  updater.start();
  autoUpdater.emit("update-downloaded", {}, "", "BlindDrop 0.8.0");
  assert.equal(dialogCount, 1);

  // Clicking Check for Updates… while the Restart dialog is open must not stack a second dialog.
  updater.checkForUpdates();
  assert.equal(dialogCount, 1);
  assert.equal(autoUpdater.calls.checkForUpdates, 0);

  // Confirming "Restart to Update" runs shutdown before native quitAndInstall().
  resolveDialog({ response: 0 });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ["prepare-shutdown", "native-quit-and-install"]);
  assert.equal(autoUpdater.calls.quitAndInstall, 1);
});
