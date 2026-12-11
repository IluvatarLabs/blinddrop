// The Keychain item Electron safeStorage keeps its key in, deleted once by a
// build signed with the team's Developer ID, so that the next one is created by
// that build (macOS).
//
// The item ("<app name> Safe Storage") seals only the passphrases of vaults set
// to Touch ID or Without asking, in quick-unlock.json; vault archives are
// passphrase-derived and never depended on it. An item created by an earlier
// unsigned release keeps that release's access list, which names Electron's
// own binary, and adding the signed app to the list removes nothing. So, on the
// first run of a build signed with the team's Developer ID, the item is deleted
// through the system's own `security` tool (safeStorage has no delete). Only
// once it is deleted, or found absent, is quick-unlock.json cleared (its sealed
// passphrases no longer open once the key is gone, so every vault returns to
// Passphrase) and the step recorded. The next Touch ID or Without asking choice
// has Chromium create a fresh item under the signed build's identity. The
// signature's requirement names the team and the bundle identifier and no
// version, so macOS should release that item to every BlindDrop build Iluvatar
// Labs signed under this identifier, the signed 0.7.0 among them, which still
// accepts a debugger (reasoned from the requirement; a read by another version
// was not tried). What the step removes is the access of the unsigned
// releases' identity.
//
// The record is kept in Electron's own data folder (`recordDir`), never in the
// configuration folder, where Restore Setup refuses a file it does not expect.
// A delete that fails (a locked keychain, a refused or timed-out `security`)
// changes nothing: no record, quick-unlock.json as it was (its entries still
// open under the old item), a line in the log, and the next launch tries
// again. A crash between the delete and the clear leaves entries that no
// longer open, which fall back to the passphrase, and no record, so the next
// launch finds the item absent and clears them. Nothing here blocks startup or
// touches a vault archive.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { writeOwnerFile } from "blinddrop/dist/owner-files.js";
import { QUICK_UNLOCK_FILE, readQuickUnlock } from "blinddrop/dist/quick-unlock.js";

const TEAM_ID = "XU24CNU359";
const CODESIGN = "/usr/bin/codesign";
const SECURITY = "/usr/bin/security";
/** `security`'s exit status when no item matches (errSecItemNotFound). */
const NOT_FOUND = 44;
/** Deletes at most this many items of the service (one per keychain in the search list). */
const MAX_DELETES = 4;
const DELETE_TIMEOUT_MS = 30_000;
export const RECREATED_FILE = "keychain-item-recreated.json";

/**
 * Whether the executable carries a Developer ID Application signature of the
 * team, read from the signature itself. An unsigned, ad hoc or Apple
 * Development build answers false.
 *
 * @param {string} executable
 */
export function signedWithTeamDeveloperId(executable) {
  const result = spawnSync(CODESIGN, ["-dv", "--verbose=2", executable], { encoding: "utf8", timeout: 10_000 });
  if (result.status !== 0) return false;
  const info = result.stderr ?? "";
  const leaf = info.match(/^Authority=(.*)$/m)?.[1] ?? "";
  return leaf.startsWith("Developer ID Application: ") && leaf.endsWith(`(${TEAM_ID})`) &&
    new RegExp(`^TeamIdentifier=${TEAM_ID}$`, "m").test(info);
}

/** One `security delete-generic-password -s <service>` run: its exit status, or null if it could not run or timed out. */
function deleteOnce(service, keychain) {
  return new Promise(resolve => {
    const args = ["delete-generic-password", "-s", service, ...(keychain === undefined ? [] : [keychain])];
    // Output discarded: it names the item, never its secret (no -g or -w).
    try {
      execFile(SECURITY, args, { timeout: DELETE_TIMEOUT_MS }, error => {
        if (error === null) resolve(0);
        else resolve(typeof error.code === "number" ? error.code : null);
      });
    } catch {
      // Node throws at once for some spawn failures (EPERM, for one) instead of calling back.
      resolve(null);
    }
  });
}

/**
 * Deletes every generic password of the service, one at a time, with the
 * system's `security` tool; resolves "deleted", "absent" or a description of
 * the failure.
 *
 * @param {string} service
 * @param {string} [keychain]
 */
export async function deleteKeychainItems(service, keychain) {
  for (let deleted = 0; deleted < MAX_DELETES; deleted += 1) {
    const status = await deleteOnce(service, keychain);
    if (status === NOT_FOUND) return deleted === 0 ? "absent" : "deleted";
    if (status !== 0) return `security exited with ${status ?? "no status (did not run or timed out)"}`;
  }
  return `still present after ${MAX_DELETES} deletes`;
}

/**
 * Clears quick-unlock.json after the item is gone, and says what it held.
 *
 * @param {string} configDir
 * @param {(line: string) => void} log
 */
function clearQuickUnlock(configDir, log) {
  const path = join(configDir, QUICK_UNLOCK_FILE);
  const cleared = { existed: existsSync(path), vaults: /** @type {string[] | null} */ ([]) };
  if (!cleared.existed) return cleared;
  try {
    cleared.vaults = Object.keys(readQuickUnlock(configDir)).sort();
  } catch {
    cleared.vaults = null;
  }
  try {
    unlinkSync(path);
  } catch (error) {
    // Its entries remain but no longer open now that the item is gone: each falls back to the passphrase.
    if (error?.code !== "ENOENT") log(`BlindDrop: could not clear ${QUICK_UNLOCK_FILE} (${error?.code ?? "error"}).`);
  }
  return cleared;
}

/**
 * Starts the step when this run needs it, and returns null when it does not:
 * already recorded, or not a team Developer ID build. Otherwise returns a
 * promise that never rejects. Once the item is deleted or absent it resolves
 * to what was cleared (`existed`: whether quick-unlock.json existed; `vaults`:
 * the vault names it held, or null if it could not be read), after clearing
 * the file and writing the record. If the delete failed it resolves to null
 * and nothing was changed.
 *
 * @param {{ configDir: string, recordDir: string, executable: string, service: string, keychain?: string, log?: (line: string) => void }} options
 *   `keychain` limits the delete to one keychain file; the app passes none.
 * @returns {Promise<{ existed: boolean, vaults: string[] | null } | null> | null}
 */
export function recreateKeychainItem({ configDir, recordDir, executable, service, keychain, log = line => console.error(line) }) {
  const record = join(recordDir, RECREATED_FILE);
  if (existsSync(record)) return null;
  if (!signedWithTeamDeveloperId(executable)) return null;

  return deleteKeychainItems(service, keychain).then(outcome => {
    if (outcome !== "deleted" && outcome !== "absent") {
      log(`BlindDrop: the Keychain item "${service}" was not deleted (${outcome}); nothing was changed, and the next launch tries again.`);
      return null;
    }
    const cleared = clearQuickUnlock(configDir, log);
    try {
      writeOwnerFile(record, `${JSON.stringify({ version: 1, recreatedAt: new Date().toISOString(), item: outcome })}\n`);
    } catch {
      log(`BlindDrop: the Keychain item "${service}" is ${outcome}, but ${RECREATED_FILE} could not be written; the next launch does this step again.`);
    }
    return cleared;
  }, () => null);
}
