// The macOS release step: Developer ID signing and notarization through Xcode's
// own export, with the developer account Xcode is signed in to. Xcode signs with
// the team's cloud-managed Developer ID certificate and uploads to Apple's notary
// service, so no certificate or notary credential is stored on this Mac or seen
// by this script (README.md beside this file, Signing and notarization).
//
//   node release-mac.mjs APP              Developer ID, notarized, stapled, verified, zipped
//   node release-mac.mjs --rehearse APP   the same with the local Apple Development
//                                         certificate and no Apple service: nothing is
//                                         notarized, stapled or assessed by Gatekeeper
//   node release-mac.mjs --no-updates APP the release steps for a development build, whose
//                                         package.json names no repository and which so
//                                         never checks for updates: a signed copy for a
//                                         developer's own Mac, not a file to publish
//
// APP is the ad hoc stamp `BLINDDROP_SIGN_IDENTITY=- npm run package` writes to
// out/BlindDrop-darwin-<arch>/BlindDrop.app; Xcode keeps the hardened runtime and
// entitlements it carries. Output, replaced on every run:
// out/release-mac/ (out/rehearsal-mac/ when rehearsing) holding the signed
// BlindDrop.app, BlindDrop-darwin-<arch>-<version>.zip, RELEASES-darwin-<arch>.json
// (when the packaged manifest names a repository, in release mode) and the Xcode archive,
// which keeps Apple's notarization record. Stops at the first failing step.
//
// APP must be a release build: its fuses, read from the binary, are the release
// set (forge.config.mjs RELEASE_FUSES; no Node inspector, no NODE_OPTIONS or
// NODE_EXTRA_CA_CERTS, asar integrity on). The default and --no-updates refuse
// anything else, including a proof build; a rehearsal accepts a proof build,
// because its development-signed output never ships and the proof drivers need
// a signed proof build.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildKind, entitlementsFor, isMachO, readFuses } from "./forge.config.mjs";
import { buildReleasesFeed, parseGitHubRepository, releasesFeedFile, releasesFeedUrl } from "./updater.mjs";

const TEAM_ID = "XU24CNU359";
// Apple: most submissions finish within 5 minutes and 98% within 15
// (developer.apple.com/documentation/security/customizing-the-notarization-workflow).
const POLL_SECONDS = 30;
const WAIT_LIMIT_MINUTES = 120;

const args = process.argv.slice(2);
const mode = args[0] === "--rehearse" || args[0] === "--no-updates" ? args[0] : undefined;
const rehearse = mode === "--rehearse";
const noUpdates = mode === "--no-updates";
const input = args[mode === undefined ? 0 : 1];
if (input === undefined || args.length !== (mode === undefined ? 1 : 2)) fail("usage: node release-mac.mjs [--rehearse | --no-updates] APP");
if (process.platform !== "darwin") fail("macOS only.");

const app = resolve(input);
const out = join(dirname(fileURLToPath(import.meta.url)), "out", rehearse ? "rehearsal-mac" : "release-mac");

function fail(message) {
  console.error(`\nrelease-mac: FAILED: ${message}`);
  process.exit(1);
}

function step(title) {
  console.log(`\n== ${title}`);
}

/** Runs a command; prints its output when asked or when it fails, and stops on failure. */
function run(command, commandArgs, { show = false, allowFailure = false } = {}) {
  const result = spawnSync(command, commandArgs, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.error) fail(`${command}: ${result.error.message}`);
  if (show || (result.status !== 0 && !allowFailure)) process.stdout.write(output.endsWith("\n") || output === "" ? output : `${output}\n`);
  if (result.status !== 0 && !allowFailure) fail(`${command} ${commandArgs.join(" ")} exited with ${result.status}`);
  return { status: result.status, output, stdout: result.stdout ?? "" };
}

const plistValue = (file, key) => run("plutil", ["-extract", key, "raw", "-o", "-", file]).output.trim();

/** Every Mach-O file in a bundle, symbolic links not followed. */
function machOFiles(root) {
  const found = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    const stat = lstatSync(path);
    if (stat.isDirectory()) found.push(...machOFiles(path));
    else if (stat.isFile() && isMachO(path)) found.push(path);
  }
  return found;
}

/** The entitlement keys a plist or a signature holds, sorted. */
function entitlementKeys(xml) {
  if (xml.trim() === "") return [];
  const json = spawnSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: xml, encoding: "utf8" });
  if (json.status !== 0) fail(`unreadable entitlements: ${json.stderr}`);
  return Object.keys(JSON.parse(json.stdout)).sort();
}

const signedEntitlements = file => entitlementKeys(run("codesign", ["-d", "--entitlements", "-", "--xml", file]).stdout);
const intendedEntitlements = file => entitlementKeys(readFileSync(entitlementsFor(file), "utf8"));

/**
 * Checks each Mach-O file's signature: the runtime flag, the intended entitlements and, when given,
 * the signing authority, team and secure timestamp. Returns one line per file.
 */
function checkSignatures(bundle, { authority, timestamp, hint = "" }) {
  const lines = [];
  for (const file of machOFiles(bundle)) {
    const name = file.slice(bundle.length + 1);
    const info = run("codesign", ["-dv", "--verbose=2", file]).output;
    const problems = [];
    if (!/^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*\bruntime\b/m.test(info)) problems.push("no hardened runtime");
    const have = signedEntitlements(file);
    const want = intendedEntitlements(file);
    if (have.join() !== want.join()) problems.push(`entitlements [${have}] instead of [${want}]`);
    if (authority !== undefined) {
      const first = info.match(/^Authority=(.*)$/m)?.[1] ?? "none";
      if (!first.startsWith(authority)) problems.push(`signed by "${first}"`);
      if (!info.includes(`TeamIdentifier=${TEAM_ID}\n`)) problems.push(`team is not ${TEAM_ID}`);
    }
    if (timestamp && !/^Timestamp=/m.test(info)) problems.push("no secure timestamp");
    if (problems.length > 0) fail(`${name}: ${problems.join("; ")}${hint}`);
    lines.push(`  ok  ${name}  [${have.join(", ") || "no entitlements"}]`);
  }
  return lines;
}

/** Prints Apple's notarization log, which Xcode saves in the archive as Submissions/<id>/notarization-log.json. */
function printNotarizationLogs(archive) {
  const logs = run("find", [join(archive, "Submissions"), "-maxdepth", "2", "-name", "notarization-log.json"], { allowFailure: true }).output.split("\n").filter(Boolean);
  if (logs.length === 0) console.log("(Xcode saved no notarization log in the archive)");
  for (const log of logs) console.log(`\n-- Apple's notarization log: ${log}\n${readFileSync(log, "utf8")}`);
}

const sleep = seconds => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);

// ── 1. The input: an ad hoc stamp carrying the runtime flag and the intended entitlements ──
step(`Input ${app}`);
const infoPlist = join(app, "Contents", "Info.plist");
if (!existsSync(infoPlist)) fail(`${app} is not an app bundle.`);
const name = plistValue(infoPlist, "CFBundleName");
const version = plistValue(infoPlist, "CFBundleShortVersionString");
const build = plistValue(infoPlist, "CFBundleVersion");
const bundleId = plistValue(infoPlist, "CFBundleIdentifier");
const executable = join(app, "Contents", "MacOS", plistValue(infoPlist, "CFBundleExecutable"));
const archs = run("lipo", ["-archs", executable]).output.trim();
const arch = { arm64: "arm64", x86_64: "x64" }[archs];
if (arch === undefined) fail(`unsupported architecture "${archs}"`);
console.log(`${name} ${version} (${build}), ${bundleId}, ${archs}`);
checkSignatures(app, { hint: ". Build the app with BLINDDROP_SIGN_IDENTITY=- npm run package." });
// Read from the binary, not from how it was built.
const kind = await buildKind(app);
console.log(`Fuses: ${Object.entries(await readFuses(app)).map(([fuse, state]) => `${fuse} ${state}`).join(", ")}`);
console.log(`Build kind (fuses): ${kind}`);
if (kind === "unknown") fail("the binary's fuses are neither a release nor a proof build (forge.config.mjs RELEASE_FUSES).");
if (kind === "proof" && !rehearse) fail("this is a proof build: it keeps the Node inspector and Chromium's remote debugging for the proof drivers and must never ship. Build without BLINDDROP_PROOF_BUILD.");
if (kind === "proof") console.log("A proof build: this rehearsal's output is for the proof drivers only.");
const asar = createRequire(import.meta.url)("@electron/asar");
const manifest = JSON.parse(asar.extractFile(join(app, "Contents", "Resources", "app.asar"), "package.json").toString("utf8"));
if (manifest.repository === undefined) {
  if (!rehearse && !noUpdates) fail("the packaged package.json names no repository, so the app would never check for updates; build with BLINDDROP_SIGN_IDENTITY=- from a checkout whose package.json names the repository (or pass --no-updates for a development copy that must not check).");
  console.log("The packaged package.json names no repository (a development build): this app will not check for updates.");
} else if (noUpdates) {
  fail(`--no-updates is for a build whose package.json names no repository; this one would check ${JSON.stringify(manifest.repository)} for updates.`);
} else {
  if (parseGitHubRepository(manifest.repository) === null) {
    fail(`the packaged package.json repository ${JSON.stringify(manifest.repository)} is not a valid GitHub owner/repo.`);
  }
  console.log(`Updates from ${releasesFeedUrl(manifest.repository, arch)}`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// ── 2. An Xcode archive around the app (APFS clone, no second full copy) ──
step("Archive");
const archive = join(out, `${name}.xcarchive`);
mkdirSync(join(archive, "Products", "Applications"), { recursive: true });
run("cp", ["-cR", app, join(archive, "Products", "Applications", basename(app))]);
writeFileSync(join(archive, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>ApplicationProperties</key><dict>
  <key>ApplicationPath</key><string>Applications/${basename(app)}</string>
  <key>Architectures</key><array><string>${archs}</string></array>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${build}</string>
  <key>SigningIdentity</key><string>-</string>
  <key>Team</key><string>${TEAM_ID}</string>
</dict>
<key>ArchiveVersion</key><integer>2</integer>
<key>CreationDate</key><date>${new Date().toISOString().replace(/\.\d+Z$/, "Z")}</date>
<key>Name</key><string>${name}</string>
<key>SchemeName</key><string>${name}</string>
</dict></plist>
`);
run("plutil", ["-lint", join(archive, "Info.plist")], { show: true });

// ── 3. Xcode export: re-sign every binary, and (release) upload to the notary service ──
// Keys from `xcodebuild -help`, "Available keys for -exportOptionsPlist".
const options = rehearse
  ? { method: "debugging", signingStyle: "manual", signingCertificate: "Apple Development", teamID: TEAM_ID, destination: "export" }
  : { method: "developer-id", signingStyle: "automatic", teamID: TEAM_ID, destination: "upload" };
const optionsPlist = join(out, "ExportOptions.plist");
writeFileSync(optionsPlist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${Object.entries(options).map(([key, value]) => `<key>${key}</key><string>${value}</string>`).join("\n")}
</dict></plist>
`);
step(rehearse ? "Export with the Apple Development certificate" : "Export with Developer ID and upload to Apple's notary service");
const exported = join(out, "export");
const exportRun = run("xcodebuild", [
  "-exportArchive", "-archivePath", archive, "-exportPath", exported, "-exportOptionsPlist", optionsPlist,
  ...(rehearse ? [] : ["-allowProvisioningUpdates"]),
], { show: true, allowFailure: true });
if (exportRun.status !== 0) {
  if (exportRun.output.includes("PLA Update available")) console.error("Apple requires the account holder to accept the latest Program License Agreement at developer.apple.com.");
  fail("Xcode export failed (output above).");
}

let signedApp;
if (rehearse) {
  signedApp = join(exported, basename(app));
} else {
  // ── 4. Wait for Apple, then export the notarized app (Xcode staples it) ──
  step("Wait for notarization");
  const notarized = join(out, "notarized");
  const deadline = Date.now() + WAIT_LIMIT_MINUTES * 60_000;
  for (;;) {
    rmSync(notarized, { recursive: true, force: true });
    const attempt = run("xcodebuild", ["-exportNotarizedApp", "-archivePath", archive, "-exportPath", notarized], { allowFailure: true });
    if (attempt.status === 0) {
      process.stdout.write(attempt.output);
      break;
    }
    const processing = /not ready for distribution|In Progress/i.test(attempt.output);
    // Seen December 4, 2026: for about half an hour after the account holder accepted a new
    // agreement, this check answered 403 between "processing" answers, and the same upload then
    // came back notarized. So it waits like "processing", within the same limit.
    const agreement = attempt.output.includes("A required agreement is missing or has expired");
    if (!processing && !agreement) {
      process.stdout.write(attempt.output);
      printNotarizationLogs(archive);
      fail("Apple did not notarize the app (output and log above).");
    }
    if (Date.now() > deadline) {
      if (agreement) process.stdout.write(attempt.output);
      fail(`still not notarized after ${WAIT_LIMIT_MINUTES} minutes; run this script again later (it uploads again).`);
    }
    console.log(agreement
      ? `${new Date().toISOString()} Apple answered 403, "a required agreement is missing or has expired". This clears by itself after the account holder has accepted a new agreement at developer.apple.com; if none was accepted, one must be. Checking again in ${POLL_SECONDS} s`
      : `${new Date().toISOString()} Apple is still processing; checking again in ${POLL_SECONDS} s`);
    sleep(POLL_SECONDS);
  }
  printNotarizationLogs(archive);
  signedApp = join(notarized, basename(app));
  step("Staple");
  run("xcrun", ["stapler", "staple", signedApp], { show: true });
}
if (!existsSync(signedApp)) fail(`Xcode wrote no ${basename(app)} under ${dirname(signedApp)}.`);
const finalApp = join(out, basename(app));
renameSync(signedApp, finalApp);

// ── 5. Verify the signed app ──
/** The checks one copy of the app must pass; `label` names the copy. */
async function verify(bundle, label) {
  step(`Verify ${label}`);
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", bundle], { show: true });
  const signedKind = await buildKind(bundle);
  if (signedKind !== kind) fail(`the signed copy's fuses read ${signedKind}, the input's ${kind}.`);
  console.log(`Build kind (fuses): ${signedKind}`);
  console.log(checkSignatures(bundle, rehearse
    ? { authority: "Apple Development:", timestamp: false }
    : { authority: "Developer ID Application:", timestamp: true }).join("\n"));
  if (rehearse) return;
  // With Gatekeeper assessments disabled (`spctl --status`), spctl accepts everything with
  // "override=security disabled" but still names the source it found.
  const assessment = run("spctl", ["-a", "-vv", "-t", "exec", bundle], { show: true }).output;
  if (!assessment.includes("source=Notarized Developer ID")) fail("Gatekeeper did not report a notarized Developer ID app.");
  run("xcrun", ["stapler", "validate", bundle], { show: true });
  // Apple's own readiness check, which gives its verdict even where Gatekeeper assessments are
  // disabled. It reports in text; a failed check does not change its exit status.
  const readiness = run("syspolicy_check", ["distribution", bundle], { show: true, allowFailure: true }).output;
  if (!readiness.includes("App passed all pre-distribution checks")) fail("syspolicy_check did not pass the app for distribution (report above).");
}
await verify(finalApp, finalApp);

// ── 6. The release zip and Squirrel.Mac static JSON feed ──
step("Zip");
const zip = join(out, `${name}-darwin-${arch}-${version}.zip`);
// Apple's command for a notarizable or distributable zip of an app.
run("ditto", ["-c", "-k", "--keepParent", finalApp, zip]);
// Unpacked inside the output folder, so a failed check leaves it there to inspect.
const unpacked = join(out, "unpacked");
run("ditto", ["-x", "-k", zip, unpacked]);
await verify(join(unpacked, basename(app)), "the app unpacked from the zip");
rmSync(unpacked, { recursive: true, force: true });

const zipBytes = readFileSync(zip);
const zipSha256 = createHash("sha256").update(zipBytes).digest("hex");
let feedPath = null;
let feedBytes = null;
if (!rehearse && manifest.repository !== undefined) {
  const feed = buildReleasesFeed({
    repository: manifest.repository,
    version,
    arch,
    zipFilename: basename(zip),
    sha256: zipSha256,
    size: zipBytes.length,
    productName: name,
  });
  feedPath = join(out, releasesFeedFile(arch));
  feedBytes = Buffer.from(`${JSON.stringify(feed, null, 2)}\n`, "utf8");
  writeFileSync(feedPath, feedBytes);
}

step(rehearse ? "Rehearsal done" : "Done");
console.log(`app  ${finalApp}`);
console.log(`zip  ${zip}`);
console.log(`     ${zipBytes.length} bytes, sha256 ${zipSha256}`);
if (feedPath !== null && feedBytes !== null) {
  console.log(`feed ${feedPath}`);
  console.log(`     ${feedBytes.length} bytes, sha256 ${createHash("sha256").update(feedBytes).digest("hex")}`);
}
if (rehearse) console.log("NOT RUN in a rehearsal: Developer ID signing, notarization, stapling, Gatekeeper assessment (spctl), stapler validate, syspolicy_check distribution.");
