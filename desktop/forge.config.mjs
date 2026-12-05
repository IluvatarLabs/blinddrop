import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
// update.electronjs.org serves a public repository's GitHub Releases, and
// Squirrel.Mac installs only an update signed like the running app. The packaged
// app names that repository, where update-electron-app reads it and the app
// looks before checking (main.mjs), only in a signed build whose runtime
// manifest names it (or its ad hoc stamp, which release-mac.mjs signs), so a
// development or unsigned build never checks for updates.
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
  hooks: {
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
