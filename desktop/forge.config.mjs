import { spawnSync } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { FuseV1Options, FuseVersion, getCurrentFuseWire } from "@electron/fuses";

// Electron's fuses, flipped in the copied Electron binary (on macOS, the
// Electron Framework) by Forge's fuses plugin. Every packaged build is a
// release build unless BLINDDROP_PROOF_BUILD=1, which builds a proof build;
// the nodeCliInspect fuse is the only difference between the two.
// - nodeCliInspect off: the main process ignores --inspect and its relatives
//   and opens no inspector on SIGUSR1 (or Windows' equivalent). main.mjs then
//   drops Chromium's remote-debugging and child-launcher switches, which no
//   fuse covers.
// - nodeOptions off: Electron ignores NODE_OPTIONS and NODE_EXTRA_CA_CERTS, so
//   a program that starts the app cannot add a certificate authority it trusts.
// - Embedded asar integrity validation and only-load-app-from-asar on: the app
//   runs only from app.asar, whose header must match the hash Packager writes
//   into the macOS Info.plist and the Windows executable (Electron validates it
//   on macOS and Windows).
// - runAsNode stays on: hosts run `blinddrop agent` and the guard through this
//   executable with ELECTRON_RUN_AS_NODE=1.
// A proof build keeps nodeCliInspect on so Playwright, which starts the app
// with --inspect=0 --remote-debugging-port=0, can drive it; it must never ship.
// release-mac.mjs reads the fuses from the binary and refuses a proof build;
// on any platform `node_modules/.bin/electron-fuses read --app <executable>`
// shows them. `npm start` runs Electron's own binary unpackaged and is
// unaffected.
const proofSetting = process.env.BLINDDROP_PROOF_BUILD;
if (proofSetting !== undefined && proofSetting !== "" && proofSetting !== "1") {
  throw new Error(`BLINDDROP_PROOF_BUILD must be 1 or unset, not "${proofSetting}".`);
}
const proofBuild = proofSetting === "1";
/** The fuses of a release build. */
export const RELEASE_FUSES = {
  [FuseV1Options.RunAsNode]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
};
const BUILD_FUSES = { ...RELEASE_FUSES, [FuseV1Options.EnableNodeCliInspectArguments]: proofBuild };

/** Each fuse this config sets, by name, as an app bundle or Electron executable has it: "on", "off" or another wire state. */
export async function readFuses(appOrExecutable) {
  const wire = await getCurrentFuseWire(appOrExecutable);
  return Object.fromEntries(Object.keys(RELEASE_FUSES).map(index => {
    const state = String.fromCharCode(wire[Number(index)] ?? 0);
    return [FuseV1Options[index], state === "1" ? "on" : state === "0" ? "off" : `state ${JSON.stringify(state)}`];
  }));
}

/**
 * Which kind of build an app bundle or Electron executable is, read from its
 * fuse wire: "release" (every fuse as RELEASE_FUSES), "proof" (the same with
 * nodeCliInspect on), or "unknown" (anything else, such as 0.7.0 and earlier).
 * On macOS the wire is in the Electron Framework; @electron/fuses finds it from
 * the bundle or its executable.
 */
export async function buildKind(appOrExecutable) {
  const fuses = await readFuses(appOrExecutable);
  const inspect = FuseV1Options[FuseV1Options.EnableNodeCliInspectArguments];
  const othersMatch = Object.entries(RELEASE_FUSES).every(([index, enabled]) =>
    FuseV1Options[index] === inspect || fuses[FuseV1Options[index]] === (enabled ? "on" : "off"));
  if (!othersMatch) return "unknown";
  if (fuses[inspect] === "off") return "release";
  if (fuses[inspect] === "on") return "proof";
  return "unknown";
}

const signingIdentity = process.env.BLINDDROP_SIGN_IDENTITY;
const keychainProfile = process.env.BLINDDROP_NOTARY_KEYCHAIN_PROFILE;
const appleId = process.env.APPLE_ID;
const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;
const teamId = process.env.APPLE_TEAM_ID;
const signed = typeof signingIdentity === "string" && signingIdentity !== "";
// "-" stamps an ad hoc signature carrying the hardened runtime and the
// entitlements below, for release-mac.mjs to have Xcode re-sign with Developer
// ID (Xcode keeps each binary's runtime flag and entitlements).
const adHoc = signingIdentity === "-";

const osxNotarize =
  typeof keychainProfile === "string" && keychainProfile !== ""
    ? { keychainProfile }
    : [appleId, appleIdPassword, teamId].every(value => typeof value === "string" && value !== "")
      ? { appleId, appleIdPassword, teamId }
      : null;

// The runtime's package manifest names the repository updates come from; a
// manifest without one gives no updates.
const runtimeManifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
// Electron's built-in autoUpdater (Squirrel.Mac, `updater.mjs`) reads a static
// JSON feed (`RELEASES-darwin-<arch>.json`) from the public repository's GitHub
// Releases, and Squirrel.Mac installs only an update signed like the running
// app. The packaged app names that repository, where `main.mjs` reads it before
// creating the updater, only in a signed build whose runtime manifest names it
// (or its ad hoc stamp, which release-mac.mjs signs), so a development or
// unsigned build has no updater and never checks.
const updateRepository = signed ? runtimeManifest.repository : undefined;

// Least privilege under the hardened runtime, for both signing routes.
// allow-jit: V8 needs it on Apple silicon (without it V8 stops at start with
// "Failed to reserve virtual memory for CodeRange"). The main executable runs
// V8 for the app and, in Node mode, for `blinddrop agent` and the guard; the
// Renderer helper runs the page; the GPU helper keeps the entitlement Chromium
// ships it with (chrome/app/helper-gpu-entitlements.plist). Every other binary
// gets none, as in Chromium's own signing: the plain helper (network and other
// utility services), ShipIt, the crash handler, and the Plugin helper, which
// Electron starts only for utilityProcess.fork({ allowLoadingUnsignedLibraries })
// and this app never does. Nothing reads the camera, microphone, Bluetooth,
// USB, location or printers, so the device entitlements in @electron/osx-sign's
// defaults are not declared.
const jitEntitlements = fileURLToPath(new URL("entitlements/allow-jit.plist", import.meta.url));
const noEntitlements = fileURLToPath(new URL("entitlements/none.plist", import.meta.url));
// @electron/osx-sign signs each binary, then each helper bundle, then the app
// bundle last; a bundle's signature sets its executable's entitlements.
const usesJit = file =>
  (file.endsWith(".app") && !file.includes(".app/")) ||
  /\.app\/Contents\/MacOS\/BlindDrop$/.test(file) ||
  / Helper \((Renderer|GPU)\)(\.app|\.app\/Contents\/MacOS\/[^/]+)$/.test(file);
/** The entitlements file for a binary or bundle path; release-mac.mjs checks the signed app against it. */
export const entitlementsFor = file => (usesJit(file) ? jitEntitlements : noEntitlements);

/** Whether a file starts with a Mach-O or universal-binary magic number. */
export function isMachO(file) {
  const magic = Buffer.alloc(4);
  const fd = openSync(file, "r");
  try {
    if (readSync(fd, magic, 0, 4, 0) < 4) return false;
  } finally {
    closeSync(fd);
  }
  return ["cffaedfe", "cefaedfe", "cafebabe", "bebafeca"].includes(magic.toString("hex"));
}

const packagerConfig = {
  name: "BlindDrop",
  executableName: "BlindDrop",
  appBundleId: "com.iluvatarlabs.blinddrop",
  appCopyright: "Copyright Iluvatar Labs",
  // Extensionless path: Electron Packager resolves .icns on macOS and .ico on Windows.
  icon: fileURLToPath(new URL("assets/app", import.meta.url)),
  asar: true,
  // The app stages this directory into host-managed plugin locations. Keep it
  // on the real filesystem: recursive fs.cp cannot traverse a directory inside
  // app.asar. Electron Packager copies extraResource beside app.asar, where the
  // packaged app reaches it through process.resourcesPath.
  extraResource: fileURLToPath(new URL("node_modules/blinddrop/plugin", import.meta.url)),
  win32metadata: {
    CompanyName: "Iluvatar Labs",
    FileDescription: "BlindDrop",
    ProductName: "BlindDrop",
    InternalName: "BlindDrop",
  },
};

// Direct-download signing needs an explicit Developer ID Application identity,
// or "-" for the ad hoc stamp release-mac.mjs takes. Do not let Forge guess from
// unrelated Development or App Store identities.
if (signed) {
  // A proof build keeps the Node inspector, and macOS releases the Keychain item
  // to any build the team signed under this identifier (keychain-item.mjs), so
  // a proof build signed for distribution would open every user's item to
  // whoever starts it. A proof build takes only the ad hoc stamp (which a
  // rehearsal re-signs with Apple Development) or an Apple Development
  // identity, and is never notarized.
  if (proofBuild && !adHoc && !signingIdentity.startsWith("Apple Development:")) {
    throw new Error("BLINDDROP_PROOF_BUILD=1 cannot be signed with this identity: a proof build takes only BLINDDROP_SIGN_IDENTITY=- or an Apple Development identity, never Developer ID.");
  }
  if (proofBuild && osxNotarize !== null) {
    throw new Error("BLINDDROP_PROOF_BUILD=1 cannot be notarized: unset the notarization settings for a proof build.");
  }
  packagerConfig.osxSign = {
    identity: signingIdentity,
    // "-" is not a Keychain identity for @electron/osx-sign to look up.
    identityValidation: !adHoc,
    // Electron Packager otherwise warns and keeps packaging an unsigned app.
    continueOnError: false,
    // The stamp only carries each binary's runtime flag and entitlements; data
    // files are sealed by their bundle's signature, so they get no ad hoc one.
    ignore: adHoc ? file => statSync(file).isFile() && !isMachO(file) : undefined,
    optionsForFile: file => ({
      hardenedRuntime: true,
      entitlements: entitlementsFor(file),
      // An ad hoc signature cannot carry a secure timestamp.
      ...(adHoc ? { timestamp: "none" } : {}),
    }),
  };
  if (osxNotarize !== null) {
    if (adHoc) throw new Error("BLINDDROP_SIGN_IDENTITY=- is an ad hoc stamp and cannot be notarized; use release-mac.mjs.");
    packagerConfig.osxNotarize = osxNotarize;
  }
}

export default {
  packagerConfig,
  // Flips the fuses in the copied Electron binary (on macOS, the Electron
  // Framework) before Packager renames and signs the app. The plugin's own ad hoc
  // re-signing of an unsigned Apple silicon build is turned off: it runs before
  // Packager renames the app and rewrites its Info.plist, which leaves the
  // signature invalid, and macOS then refuses that app any Keychain item
  // (errSecCSInfoPlistFailed). postPackage runs the same command afterwards.
  plugins: [new FusesPlugin({ version: FuseVersion.V1, resetAdHocDarwinSignature: false, ...BUILD_FUSES })],
  hooks: {
    // An unsigned Mac build: the ad hoc signature the modified binary needs to
    // start on Apple silicon, over the finished app (the plugin's command), so
    // it stays valid. A signed build is signed by Packager instead.
    async postPackage(_forgeConfig, { platform, outputPaths }) {
      if (signed || platform !== "darwin") return;
      for (const outputPath of outputPaths) {
        const app = join(outputPath, `${packagerConfig.name}.app`);
        const result = spawnSync("codesign", ["--sign", "-", "--force", "--preserve-metadata=entitlements,requirements,flags,runtime", "--deep", app], { encoding: "utf8" });
        if (result.status !== 0) throw new Error(`Ad hoc signing ${app} failed: ${result.stderr}`);
      }
    },
    // The copied app, before it is archived and signed.
    async packageAfterCopy(_forgeConfig, buildPath, _electronVersion, platform) {
      if (updateRepository === undefined || platform !== "darwin") return;
      const path = join(buildPath, "package.json");
      const manifest = JSON.parse(await readFile(path, "utf8"));
      manifest.repository = updateRepository;
      await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
    },
  },
  makers: [
    {
      // Portable zip archive for macOS, Linux, and Windows (no Wine/Mono required
      // when cross-building Windows on Linux/macOS; Squirrel/MSIX installers wait
      // for a Windows host or Windows CI runner).
      name: "@electron-forge/maker-zip",
      platforms: ["darwin", "linux", "win32"],
    },
    {
      name: "@electron-forge/maker-deb",
      platforms: ["linux"],
      config: {
        options: {
          name: "blinddrop",
          productName: "BlindDrop",
          genericName: "Credential Vault",
          description: "Local encrypted credentials for authorized agent requests",
          bin: "BlindDrop",
          icon: fileURLToPath(new URL("assets/app.png", import.meta.url)),
          categories: ["Utility", "Development"],
          homepage: "https://github.com/IluvatarLabs/blinddrop",
          maintainer: "Iluvatar Labs <iluvatarlabs@users.noreply.github.com>",
        },
      },
    },
  ],
};
