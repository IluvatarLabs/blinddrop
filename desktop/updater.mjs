// Built-in macOS automatic updates for signed BlindDrop releases.
//
// Uses Electron's built-in `autoUpdater` (Squirrel.Mac) with `serverType: "json"`
// against the public repository's GitHub Releases static JSON feed
// (`RELEASES-darwin-<arch>.json`), with no third-party update service or extra
// dependency. Active only in a packaged macOS build whose packaged package.json
// names a valid GitHub repository (`forge.config.mjs` writes it only in signed
// builds). Development, unpackaged, unsigned, `--no-updates`, Linux and Windows
// builds get `null`, no menu item, no Settings toggle, and make zero requests.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

export const UPDATER_PREFS_FILE = "updater.json";
export const STARTUP_DELAY_MS = 10_000;
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

const GITHUB_SLUG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9_.-]+$/;
const SAFE_ARCH = /^[a-z0-9]+$/;
const SAFE_VERSION = /^[A-Za-z0-9._+-]+$/;
const SAFE_FILENAME = /^[A-Za-z0-9._+-]+$/;
const SHA256_HEX = /^[0-9a-f]{64}$/i;
const DEFAULT_ERROR_DETAIL = "BlindDrop could not check GitHub Releases right now. Try again later.";

/**
 * Extracts and strictly validates a GitHub `owner/repo` slug from a package.json
 * `repository` field (shorthand string, HTTPS/git URL, or `{ url }`). Returns
 * `null` for anything missing, non-GitHub, or malformed.
 *
 * @param {unknown} repository
 * @returns {string | null}
 */
export function parseGitHubRepository(repository) {
  let raw = null;
  if (typeof repository === "string") {
    raw = repository.trim();
  } else if (typeof repository === "object" && repository !== null && typeof repository.url === "string") {
    raw = repository.url.trim();
  }
  if (raw === null || raw === "") return null;

  let candidate = null;
  if (raw.startsWith("github:")) {
    candidate = raw.slice("github:".length);
  } else if (raw.startsWith("git@github.com:")) {
    candidate = raw.slice("git@github.com:".length);
  } else if (/^(?:git\+)?https:\/\//i.test(raw)) {
    let parsed;
    try {
      parsed = new URL(raw.replace(/^git\+/i, ""));
    } catch {
      return null;
    }
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname.toLowerCase() !== "github.com" ||
      parsed.port !== "" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return null;
    }
    candidate = parsed.pathname.replace(/^\/+|\/+$/g, "");
  } else if (!raw.includes("://") && !raw.includes(":") && !raw.includes("?") && !raw.includes("#")) {
    candidate = raw.replace(/^\/+|\/+$/g, "");
  } else {
    return null;
  }

  candidate = candidate.replace(/\.git$/i, "");
  if (!GITHUB_SLUG.test(candidate)) return null;
  const [owner, repo] = candidate.split("/");
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return `${owner}/${repo}`;
}

/**
 * Architecture-qualified Squirrel.Mac static JSON feed filename.
 *
 * @param {string} [arch]
 * @returns {string}
 */
export function releasesFeedFile(arch = process.arch) {
  if (typeof arch !== "string" || !SAFE_ARCH.test(arch)) {
    throw new Error(`Unsupported architecture for update feed: ${JSON.stringify(arch)}`);
  }
  return `RELEASES-darwin-${arch}.json`;
}

/**
 * GitHub Releases latest-download URL for the arch-qualified Squirrel.Mac feed,
 * or `null` if the repository or architecture is invalid.
 *
 * @param {unknown} repository
 * @param {string} [arch]
 * @returns {string | null}
 */
export function releasesFeedUrl(repository, arch = process.arch) {
  const slug = parseGitHubRepository(repository);
  if (slug === null || typeof arch !== "string" || !SAFE_ARCH.test(arch)) return null;
  return `https://github.com/${slug}/releases/latest/download/${releasesFeedFile(arch)}`;
}

/**
 * Builds the Squirrel.Mac `serverType: "json"` feed payload pointing at a
 * release's signed, notarized macOS zip on GitHub Releases.
 *
 * @param {{
 *   repository: unknown,
 *   version: string,
 *   arch: string,
 *   zipFilename?: string,
 *   sha256: string,
 *   size: number,
 *   pubDate?: string,
 *   productName?: string,
 * }} input
 */
export function buildReleasesFeed({
  repository,
  version,
  arch,
  zipFilename,
  sha256,
  size,
  pubDate,
  productName = "BlindDrop",
}) {
  const slug = parseGitHubRepository(repository);
  if (slug === null) {
    throw new Error(`Invalid GitHub repository for update feed: ${JSON.stringify(repository)}`);
  }
  if (typeof version !== "string" || !SAFE_VERSION.test(version)) {
    throw new Error(`Invalid release version for update feed: ${JSON.stringify(version)}`);
  }
  if (typeof arch !== "string" || !SAFE_ARCH.test(arch)) {
    throw new Error(`Invalid architecture for update feed: ${JSON.stringify(arch)}`);
  }
  const filename = zipFilename ?? `${productName}-darwin-${arch}-${version}.zip`;
  if (typeof filename !== "string" || !SAFE_FILENAME.test(filename) || filename === "." || filename === "..") {
    throw new Error(`Invalid zip filename for update feed: ${JSON.stringify(filename)}`);
  }
  if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
    throw new Error("Invalid SHA-256 hex digest for update feed.");
  }
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error("Invalid archive size for update feed.");
  }
  const publishedAt = pubDate ?? new Date().toISOString().replace(/\.\d+Z$/, "Z");
  return {
    currentRelease: version,
    releases: [
      {
        version,
        updateTo: {
          version,
          pub_date: publishedAt,
          name: version,
          url: `https://github.com/${slug}/releases/download/v${version}/${filename}`,
          sha256: sha256.toLowerCase(),
          size,
        },
      },
    ],
  };
}

/**
 * Reads `autoUpdate` from `updater.json`, defaulting to `true` when absent,
 * unreadable, or invalid.
 *
 * @param {string} prefsPath
 * @returns {boolean}
 */
export function readAutoUpdatePref(prefsPath) {
  try {
    const parsed = JSON.parse(readFileSync(prefsPath, "utf8"));
    return typeof parsed?.autoUpdate === "boolean" ? parsed.autoUpdate : true;
  } catch {
    return true;
  }
}

/**
 * Writes `updater.json` atomically at mode 0600 via an exclusive sibling file.
 * Kept out of core `settings.json` so strict settings validation and downgrades
 * remain unaffected.
 *
 * @param {string} prefsPath
 * @param {boolean} enabled
 */
export function writeAutoUpdatePref(prefsPath, enabled) {
  if (typeof enabled !== "boolean") {
    throw new TypeError("autoUpdate must be a boolean.");
  }
  mkdirSync(dirname(prefsPath), { recursive: true, mode: 0o700 });
  const nonce = randomBytes(12).toString("hex");
  const temporary = join(dirname(prefsPath), `.${basename(prefsPath)}.${process.pid}.${nonce}.tmp`);
  let descriptor;
  let published = false;
  try {
    descriptor = openSync(temporary, "wx", 0o600);
    writeFileSync(descriptor, `${JSON.stringify({ autoUpdate: enabled }, null, 2)}\n`);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, prefsPath);
    published = true;
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve original failure.
      }
    }
    if (!published) {
      try {
        unlinkSync(temporary);
      } catch {
        // Temporary file may never have been created.
      }
    }
  }
}

function readyMessage(releaseName) {
  const label = typeof releaseName === "string" ? releaseName.trim() : "";
  if (label === "") return "An update for BlindDrop is ready to install";
  if (/^blinddrop\b/i.test(label)) return `${label} is ready to install`;
  return `BlindDrop ${label} is ready to install`;
}

function sanitizeErrorDetail(error) {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const firstLine = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean);
  if (!firstLine) return DEFAULT_ERROR_DETAIL;
  const cleaned = firstLine
    // Strip userinfo (including passwords containing `@`) from any URL scheme.
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/]+@/gi, "$1")
    // Redact file:// URLs so local filesystem paths are not shown.
    .replace(/\bfile:\/\/[^\s)"']+/gi, "[local path]")
    // Strip query strings and fragments from any URL scheme.
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]+)[?#][^\s)"']*/gi, "$1")
    // Redact absolute POSIX paths (e.g. Squirrel.Mac cache or app bundle paths).
    .replace(/(^|[\s("'])\/(?:Users|var|private|Library|Applications|tmp|home|etc|opt|usr)\/[^\s)"']*/gi, "$1[local path]")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned === "" || cleaned.startsWith("at ")) return DEFAULT_ERROR_DETAIL;
  return cleaned.length > 200 ? `${cleaned.slice(0, 197)}\u2026` : cleaned;
}

/**
 * Creates the macOS updater controller, or returns `null` when this build must
 * have no updater (unpackaged, non-macOS, missing/invalid repository, or
 * `setFeedURL` failure). Makes zero network requests until `start()` or
 * `checkForUpdates()` is called.
 *
 * @param {{
 *   platform?: string,
 *   arch?: string,
 *   isPackaged: boolean,
 *   repository: unknown,
 *   currentVersion: string,
 *   userDataDir: string,
 *   autoUpdater: {
 *     setFeedURL: (options: { url: string, serverType: "json" }) => void,
 *     checkForUpdates: () => void,
 *     quitAndInstall: () => void,
 *     on: (event: string, listener: (...args: any[]) => void) => unknown,
 *     removeListener?: (event: string, listener: (...args: any[]) => void) => unknown,
 *     off?: (event: string, listener: (...args: any[]) => void) => unknown,
 *   },
 *   showDialog: (options: {
 *     type: "info" | "warning" | "error",
 *     message: string,
 *     detail: string,
 *     buttons: string[],
 *     defaultId?: number,
 *     cancelId?: number,
 *   }) => Promise<{ response: number }>,
 *   quitAndInstall?: () => void | Promise<void>,
 *   onStateChange?: (state: { status: "idle" | "checking" | "downloading" | "downloaded", canCheck: boolean }) => void,
 *   setTimeoutFn?: typeof setTimeout,
 *   clearTimeoutFn?: typeof clearTimeout,
 *   setIntervalFn?: typeof setInterval,
 *   clearIntervalFn?: typeof clearInterval,
 *   now?: () => number,
 *   startupDelayMs?: number,
 *   checkIntervalMs?: number,
 *   log?: (line: string) => void,
 * }} options
 */
export function createUpdater({
  platform = process.platform,
  arch = process.arch,
  isPackaged,
  repository,
  currentVersion,
  userDataDir,
  autoUpdater,
  showDialog,
  quitAndInstall = () => autoUpdater.quitAndInstall(),
  onStateChange = () => {},
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  now = () => Date.now(),
  startupDelayMs = STARTUP_DELAY_MS,
  checkIntervalMs = CHECK_INTERVAL_MS,
  log = line => console.error(line),
}) {
  if (platform !== "darwin" || isPackaged !== true) return null;
  const feedUrl = releasesFeedUrl(repository, arch);
  if (feedUrl === null) return null;
  if (typeof userDataDir !== "string" || userDataDir === "") return null;
  if (autoUpdater === null || autoUpdater === undefined) return null;

  try {
    autoUpdater.setFeedURL({ url: feedUrl, serverType: "json" });
  } catch {
    log("BlindDrop: automatic updates are unavailable for this install.");
    return null;
  }

  const prefsPath = join(userDataDir, UPDATER_PREFS_FILE);
  let autoUpdate = readAutoUpdatePref(prefsPath);
  /** @type {"idle" | "checking" | "downloading" | "downloaded"} */
  let status = "idle";
  let manualCheck = false;
  let downloadedVersion = "";
  let started = false;
  let stopped = false;
  let restartPromptOpen = false;
  /** @type {number | null} */
  let lastCheckAt = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let startupTimer = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let intervalTimer = null;

  const canCheckNow = () => status === "idle" || status === "downloaded";

  function notifyState() {
    try {
      onStateChange({ status, canCheck: canCheckNow() });
    } catch {
      // UI listener failure must never break the updater state machine.
    }
  }

  function setStatus(next) {
    if (status === next) return;
    status = next;
    notifyState();
  }

  function clearTimers() {
    if (startupTimer !== null) {
      clearTimeoutFn(startupTimer);
      startupTimer = null;
    }
    if (intervalTimer !== null) {
      clearIntervalFn(intervalTimer);
      intervalTimer = null;
    }
  }

  function safeDialog(options) {
    try {
      return Promise.resolve(showDialog(options)).catch(() => ({ response: options.cancelId ?? 0 }));
    } catch {
      return Promise.resolve({ response: options.cancelId ?? 0 });
    }
  }

  async function promptRestart() {
    if (stopped || restartPromptOpen) return;
    restartPromptOpen = true;
    try {
      const result = await safeDialog({
        type: "info",
        message: readyMessage(downloadedVersion),
        detail:
          "Restart BlindDrop to finish updating, or choose Later to install the update the next time you quit. Every vault locks before BlindDrop restarts.",
        buttons: ["Restart to Update", "Later"],
        defaultId: 0,
        cancelId: 1,
      });
      if (result?.response === 0 && !stopped) {
        await Promise.resolve(quitAndInstall()).catch(() => undefined);
      }
    } finally {
      restartPromptOpen = false;
    }
  }

  function showUpToDate() {
    const versionText = typeof currentVersion === "string" && currentVersion.trim() !== ""
      ? `BlindDrop ${currentVersion.trim()} is the newest version available.`
      : "This is the newest version available.";
    void safeDialog({
      type: "info",
      message: "You\u2019re up to date",
      detail: versionText,
      buttons: ["OK"],
      defaultId: 0,
      cancelId: 0,
    });
  }

  function showCheckError(error) {
    void safeDialog({
      type: "info",
      message: "Could not check for updates",
      detail: sanitizeErrorDetail(error),
      buttons: ["OK"],
      defaultId: 0,
      cancelId: 0,
    });
  }

  function runCheck(manual) {
    if (stopped) return;
    if (status === "downloaded") {
      if (manual) void promptRestart();
      return;
    }
    if (status === "checking" || status === "downloading") return;
    if (!manual && !autoUpdate) return;

    manualCheck = manual;
    lastCheckAt = now();
    setStatus("checking");
    try {
      autoUpdater.checkForUpdates();
    } catch (error) {
      const wasManual = manualCheck;
      manualCheck = false;
      setStatus("idle");
      if (wasManual && !stopped) showCheckError(error);
    }
  }

  function scheduleTimers({ includeStartupCheck }) {
    clearTimers();
    if (stopped || !autoUpdate || status === "downloaded") return;
    if (includeStartupCheck) {
      startupTimer = setTimeoutFn(() => {
        startupTimer = null;
        runCheck(false);
      }, startupDelayMs);
      startupTimer?.unref?.();
    }
    intervalTimer = setIntervalFn(() => {
      runCheck(false);
    }, checkIntervalMs);
    intervalTimer?.unref?.();
  }

  // `runCheck()` already transitions `idle -> checking` synchronously before
  // invoking `autoUpdater.checkForUpdates()`. Electron dispatches Squirrel KVO
  // notifications asynchronously on the main queue, so ignore late
  // `checking-for-update` events and only move `checking -> downloading` on
  // `update-available` to avoid stranding `status` after `update-not-available`
  // or `error`.
  const onUpdateAvailable = () => {
    if (stopped) return;
    if (status === "checking") setStatus("downloading");
  };

  const onUpdateNotAvailable = () => {
    const wasManual = manualCheck;
    manualCheck = false;
    if (status !== "downloaded") setStatus("idle");
    if (wasManual && !stopped) showUpToDate();
  };

  const onUpdateDownloaded = (_event, _releaseNotes, releaseName) => {
    manualCheck = false;
    downloadedVersion = typeof releaseName === "string" ? releaseName.trim() : "";
    clearTimers();
    setStatus("downloaded");
    if (!stopped) void promptRestart();
  };

  const onError = error => {
    const wasManual = manualCheck;
    manualCheck = false;
    if (status !== "downloaded") setStatus("idle");
    if (wasManual && !stopped) showCheckError(error);
  };

  autoUpdater.on("update-available", onUpdateAvailable);
  autoUpdater.on("update-not-available", onUpdateNotAvailable);
  autoUpdater.on("update-downloaded", onUpdateDownloaded);
  autoUpdater.on("error", onError);

  function removeListener(event, listener) {
    if (typeof autoUpdater.off === "function") autoUpdater.off(event, listener);
    else if (typeof autoUpdater.removeListener === "function") autoUpdater.removeListener(event, listener);
  }

  return {
    feedUrl,
    get status() {
      return status;
    },
    get canCheck() {
      return canCheckNow();
    },
    getSettings() {
      return { available: true, autoUpdate };
    },
    setAutoUpdate(enabled) {
      if (typeof enabled !== "boolean") {
        throw new TypeError("autoUpdate must be a boolean.");
      }
      writeAutoUpdatePref(prefsPath, enabled);
      autoUpdate = enabled;
      if (!enabled) {
        clearTimers();
      } else if (started && !stopped && status !== "downloaded") {
        const due = lastCheckAt === null || now() - lastCheckAt >= checkIntervalMs;
        scheduleTimers({ includeStartupCheck: due });
      }
      return { available: true, autoUpdate };
    },
    start() {
      if (started || stopped) return;
      started = true;
      if (autoUpdate && status !== "downloaded") {
        scheduleTimers({ includeStartupCheck: true });
      }
    },
    checkForUpdates() {
      runCheck(true);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimers();
      removeListener("update-available", onUpdateAvailable);
      removeListener("update-not-available", onUpdateNotAvailable);
      removeListener("update-downloaded", onUpdateDownloaded);
      removeListener("error", onError);
    },
  };
}
