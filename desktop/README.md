# BlindDrop desktop app

A thin Electron shell around the BlindDrop owner interface. The app starts the
same owner server the `blinddrop ui` command starts, in its own main process, and
shows the same page in a native window. The shell adds no separate secret store
or archive: the embedded owner server owns vault operations and holds unlocked
passphrases in memory, exactly as in the browser workflow. The one exception is
opt-in: a vault set to Touch ID (macOS) or Without asking keeps its passphrase
sealed with Electron `safeStorage` (macOS Keychain, Linux system keyring such as
GNOME Keyring, or Windows DPAPI; see The settings file). What the app
adds is the native desktop integration around it — the window and its sizes,
application menu, system tray/menu-bar icon, native file dialogs, file manager
reveal, Move to Trash, Open at login, Touch ID (macOS), and locking when the
computer sleeps or the screen locks (macOS and Windows).

For normal use, download the desktop app from the [release page](https://github.com/IluvatarLabs/blinddrop/releases/latest) (macOS `.zip`, Linux `.deb` or `.zip`, or the experimental Windows `.zip`). No Node, global CLI or PATH setup is needed. Create or open a vault, save a connection from a template, and install the integration for your agent app (Claude Code, local Codex, Grok Build or Gemini CLI) under Settings → Sessions. The prerequisites below apply only to building from source.

**Platform status:** macOS (`arm64`) is the primary app. Linux (`x86_64`) `.deb` and `.zip` builds are early. The `.deb` has been installed with `apt` and used on one Ubuntu 26.04 desktop (GNOME on Wayland) with the Chromium sandbox on: the window, the tray menu, Without asking through GNOME Keyring, and real Claude Code sessions. Not yet tested on Linux: other distributions, KDE and X11; a login starting the app through Open at login; automatic locking; KWallet, or a keyring that asks for its password; agent apps other than Claude Code; the tray icon as drawn and clicks on it; the `.zip` on a desktop; and the unlock window an agent's call brings up. Started the ordinary way on Ubuntu 26.04, the unpacked `.deb` and the unzipped `.zip` both stop with Chromium's sandbox error. Install the `.deb` on Ubuntu 24.04+: its package sets the root-owned `chrome-sandbox` Chromium expects, which the `.zip` cannot. Windows (`win32-x64`) portable `.zip` builds can be cross-packaged from Linux without Wine but have never been run on Windows; on Windows the app installs only the skill and the MCP server for an agent app (no guard hook) and gives agents no `run --app` command.

## Prerequisites

- Node 22 and npm. The runtime requires `^22.13.0 || >=23.5.0`, but the build
  toolchain does not work on Node 26: `electron-forge` exits silently with
  status 0 while extracting the Electron archive and writes no `out/`. Build and
  run under Node 22. If Node 22 is not the default `node` on the machine, put it
  first on the path for the command:

  ```sh
  PATH=/usr/local/bin:$PATH npm run make
  ```

  Replace `/usr/local/bin` with whichever directory holds the Node 22 binary.
- macOS or Linux (`x86_64`) for native builds. On Linux, `@electron-forge/maker-deb` requires `dpkg-deb` and `fakeroot`. To cross-package the portable Windows `win32-x64` `.zip` from Linux (no Wine required), run `npx electron-forge make --platform=win32 --arch=x64`.

## Build and run

Run all four commands from this directory.

```sh
npm run vendor    # pack the runtime in the repository root into vendor/
npm install       # install Electron, Electron Forge, and the packed runtime
npm start         # run the app from source
npm run make      # build a distributable .app
```

`npm run vendor` writes `vendor/blinddrop-<version>.tgz`. `npm install` then
installs that tarball as the `blinddrop` dependency, so the app always hosts a
packed copy of the runtime rather than the working tree. After changing the
runtime or owner page without changing its version, explicitly refresh the local
tarball dependency; an ordinary install can retain the previous copy:

```sh
npm run vendor
npm install --force ./vendor/blinddrop-0.8.0.tgz
```

`package-lock.json` is not committed. The sole entry under `dependencies` is
the vendored tarball, and npm records an integrity hash for it; `npm run vendor`
produces a new tarball on every runtime change, so a committed lock file would
be stale immediately and `npm ci` could never resolve it, because `vendor/` is
not committed either. The build dependencies in `devDependencies` are pinned to
exact versions in `package.json` instead.

The first `npm start` or `npm run make` downloads the Electron binary (about
115 MB) into `node_modules/electron/dist`. Electron fetches it on first use
rather than from an install script, so nothing is downloaded during
`npm install`.

`npm run package` produces the unpacked app bundle in `out/BlindDrop-<platform>-<arch>/`. `npm run make` produces platform distributables:
- **macOS:** `out/make/zip/darwin/<arch>/BlindDrop-darwin-<arch>-<version>.zip`
- **Linux (`x86_64`):** `out/make/deb/x64/blinddrop_<version>_amd64.deb` (recommended on Ubuntu 24.04+ because `apt install` sets root-owned `4755` `chrome-sandbox`, which the unzipped `.zip` lacks; seen on 26.04) and `out/make/zip/linux/x64/BlindDrop-linux-x64-<version>.zip`
- **Windows (`win32-x64`, cross-built with `npx electron-forge make --platform=win32 --arch=x64`):** `out/make/zip/win32/x64/BlindDrop-win32-x64-<version>.zip` (portable zip; Squirrel/MSIX installers await a Windows host/CI runner)

### Which archive the app opens

Nothing has to exist before the first launch. The app picks a vault in this
order:

1. `--vault <path>`, mirroring the runtime's global option.
2. `lastVault` from the settings file, which the owner page records whenever a
   vault is created or unlocked, except a Without asking unlock for an agent's
   call.
3. `~/.config/blinddrop/vault.enc`, the runtime's default path.

The page, not the app, decides what to show: Unlock for an existing setup,
including registered files that are missing, and Welcome for first use.
Missing files offer Locate file; selecting the original or an encrypted backup
preserves the vault name and connection references and requires an unlock.
From the welcome screen the owner
creates a vault anywhere, or opens an existing one, and `File › Open vault…`
(⌘O) does the same later.

From source, the argument goes after a second `--`, because the first one
belongs to npm:

```sh
npm start -- -- --vault <path>
```

The built app takes it directly:

```sh
open out/BlindDrop-darwin-<arch>/BlindDrop.app --args --vault <path>
```

`--vault` without a usable value is refused rather than ignored, so a mistyped
option cannot quietly open another archive instead.

### The settings file

Settings live at `<config dir>/settings.json` with mode 0600, where
`<config dir>` is the directory of the default vault path
(`~/.config/blinddrop`). The owner server owns that file; the app reads it once
at start for the selected archive and native settings, and never writes it directly. It also holds the
appearance, the session port and session-file switches, the recent vaults, the
last backup time, and native preferences: Open at login, Show Dock icon,
Lock when the Mac sleeps, Lock when the screen locks, and the idle-lock timeout.

`<config dir>/quick-unlock.json`, mode 0600, exists only while a vault is set
to Touch ID (macOS) or Without asking in Settings → Vaults → Unlock. It holds
each such vault's passphrase, keyed by vault name and sealed by the app with
Electron `safeStorage` (macOS Keychain, a Linux system keyring such as GNOME
Keyring, or Windows DPAPI). On Linux, BlindDrop rejects Chromium's
unencrypted `basic_text` and `unknown` backends and disables Without asking
when no real system keyring is available. The owner server writes and
deletes it; Back Up Setup leaves it out and Restore Setup deletes it. An
unsigned build's code identity is Electron's own binary, so macOS releases the
key to any program running the same unmodified Electron release. On its first
start, a build signed with the team's Developer ID (from 0.7.1) recreates the
item (`keychain-item.mjs`): it first deletes every "BlindDrop Safe Storage"
generic password with `/usr/bin/security delete-generic-password`
(safeStorage has no delete). Only once the item is deleted or absent does it
read the vault names in `quick-unlock.json`, delete that file, and record the
step in `keychain-item-recreated.json` in Electron's data folder
(`app.getPath("userData")`, `~/Library/Application Support/BlindDrop`), so it
never runs twice for that folder. The record stays out of `<config dir>`,
because Restore Setup refuses a configuration folder holding a file it does
not expect there. A failed delete (a locked keychain, a refused or timed-out
`security`) changes nothing, logs a line and is tried again at the next start;
the old item and its sealed passphrases keep working meanwhile. Until the step
settles, safeStorage reports encryption as unavailable and no Touch ID prompt
is offered, so nothing is sealed under the old item. If the file held vaults,
a message names them and says to turn the choice back on in Settings → Vaults
→ Unlock; the next Touch ID or Without asking choice has Chromium create a
fresh item. Its access is the signing requirement of the build that made it,
which names the team and the bundle identifier and no version, so macOS
releases it to any BlindDrop build the team signed under this identifier, the
signed 0.7.0 among them, which still accepts a debugger (reasoned from the
requirement; a read by another version was not tried). What the step removes
is the access of the unsigned releases' identity. Unsigned, ad hoc and Apple
Development builds never run the step, and neither does a run started with
`--use-mock-keychain` or with a `HOME` that is not the account's home folder
(because Electron's data folder does not follow `HOME` while `security`'s
keychain search list does, so that run would consume the one-time record
without seeing the real login keychain). In a `--use-mock-keychain` run (macOS),
Chromium seals with a fixed, published key instead of the Keychain. And macOS picks the keychains it
searches from `HOME`, so under a `HOME` a starting program prepared a
passphrase could be sealed under a Keychain item in keychains of its own. So
the app seals nothing in a run started with that switch, or whose
`os.homedir()` is not the account's home folder (`os.userInfo().homedir`,
both resolved; an empty or relative `HOME` counts as different), unless the
Node inspector is open (a proof build started by its drivers); stored
passphrases are still tried, and Settings → Vaults → Unlock shows Touch ID
and Without asking greyed out with the reason (`sealingRefused` in
`desktop:unlock-availability`). The system's keychain search list was shown
to follow `HOME` in an ordinary program; BlindDrop's own lookup under a
changed `HOME` was not run.

### Release builds, proof builds and startup checks

`forge.config.mjs` sets Electron's fuses (`RELEASE_FUSES`): `runAsNode` on,
because agents and the guard hook run this executable as Node.js;
`nodeCliInspect` off (no `--inspect`, no inspector on `SIGUSR1`);
`nodeOptions` off (no `NODE_OPTIONS` or `NODE_EXTRA_CA_CERTS`, in the app or in
Node mode, so programs started with `run --app` do not receive them either);
and `onlyLoadAppFromAsar` and `embeddedAsarIntegrityValidation` on (the app's
code comes only from `app.asar`, whose header macOS checks against the hash in
`Info.plist` at every start). `BLINDDROP_PROOF_BUILD=1 npm run package` makes
a proof build, which differs only in `nodeCliInspect` on, so the Playwright
drivers can attach; `release-mac.mjs` reads the fuses from the binary and
refuses a proof build except when rehearsing, and `forge.config.mjs` refuses
to sign a proof build with any identity but `-` (ad hoc) or an Apple
Development one, or to notarize it. Read the fuses with
`npx @electron/fuses read --app <app>`.

`main.mjs` then, before anything reads a vault or the network, refuses to
start, unless the Node inspector is open (only a proof build allows it):
when `NODE_DEBUG`, `NODE_COMPILE_CACHE` or `ELECTRON_ENABLE_LOGGING` is set,
because each is read before the module runs; and when the command line holds
any switch the app does not define; and when it has a Node.js IPC channel or
cluster worker state (`process.channel`, `NODE_UNIQUE_ID`, `cluster.isWorker`;
Node reads and deletes `NODE_CHANNEL_FD` and `NODE_UNIQUE_ID` before the module
runs, and with them every `listen()` would ask the starting program for its
socket). It accepts `--vault` and, on macOS,
`--use-mock-keychain` and Launch Services' `-psn_` argument, and counts as a
switch anything Chromium would parse as one, also after a bare `--`. The
message names the variable or switch, on stderr and in an error box. On Linux
the box waits for the ready event, so a start from the app menu or at login
shows it; before that the app removes every switch it refuses from Chromium's
command line (`app.commandLine.removeSwitch`), so Chromium does not act on it
while the box shows (a remote-debugging port listened behind the box before
this), then after ready it empties the session's spell-check list and shows
the box with `dialog.showMessageBox`, which keeps the main loop running, so
OK or a quit such as `SIGTERM` ends the app with status 1. Switches read
before `main.mjs` (V8 flags, the zygote's prefix, and the Node options
Electron takes from the command line) still take effect in a refused start.
It then deletes `GRPC_DEFAULT_SSL_ROOTS_FILE_PATH`,
`NODE_TLS_REJECT_UNAUTHORIZED`, `SSL_CERT_FILE`, `SSL_CERT_DIR`,
`NODE_USE_SYSTEM_CA` and `CBOR_EXTRACT_PREBUILD` from its environment, which also keeps them from the
agent apps' command-line tools it runs (`integrations.mjs`); programs started
with `run --app` run under a separate Node-mode process and keep them. The
owner windows' session is set to connect directly (`setProxy({ mode:
"direct" })`, awaited before the first page loads); nothing else uses that
session, and updates go through Squirrel.Mac. The refusal cannot help when a
`NODE_COMPILE_CACHE` folder already holds compiled code for `main.mjs`:
Node.js loads that before the check runs (SECURITY.md). On Linux and Windows
the app also empties the session's spell-check language list as soon as it is
ready, before anything is awaited, so Chromium downloads no Hunspell
dictionary (it still makes an empty `Dictionaries` folder).

## Running the built app

Launch `BlindDrop.app` from Finder. The release notes identify the signing and notarization status of each downloadable artifact. Replacing the app preserves the separate owner data directory; quit first, replace the app, then reopen it. It starts locked and moves installed integrations to its bundled version.

A signed macOS release is built to update itself (`updater.mjs`) with Electron's built-in `autoUpdater` (Squirrel.Mac) reading the static JSON feed `https://github.com/<owner>/<repo>/releases/latest/download/RELEASES-darwin-<arch>.json` (`RELEASES-darwin-arm64.json` on Apple silicon) directly from GitHub Releases, with no third-party update service. The packaged app enables the updater only on macOS when packaged and when its `package.json` names a valid GitHub repository, which the Forge `packageAfterCopy` hook writes only when `BLINDDROP_SIGN_IDENTITY` is set and the runtime's own `package.json` names a repository. A development, unpackaged, unsigned, `--no-updates`, Linux or Windows build therefore has no updater, no `Check for Updates…` menu item, no **Update automatically** toggle in Settings → General, and makes zero update requests. When active, **Update automatically** (default on, stored in `updater.json` mode `0600` in Electron's `userData` folder rather than `settings.json`) checks shortly after startup and once every 24 hours, stays silent when up to date or offline, downloads a newer signed release in the background, and offers **Restart to Update** or **Later**. **BlindDrop → Check for Updates…** (right under **About BlindDrop**) checks on demand whether automatic updates are on or off, or reopens the restart prompt if an update is already downloaded without downloading it twice. **Restart to Update** locks every vault and closes the owner runtime before calling `autoUpdater.quitAndInstall()`, and choosing **Later** hands off on the next Quit so Squirrel.Mac installs the staged update after vaults lock. An update failure never affects startup. Squirrel.Mac does not update an app running from a read-only or translocated location, so install it in `/Applications`. On December 9, 2026 two Developer ID signed test builds of one commit (not notarized, with their own bundle identifier and a loopback update host) exercised it on one Mac: the older build found and downloaded the newer one, and ShipIt replaced the app once it ended. **Restart to Update** was chosen three times, each by an input the rehearsal did not send; each time the app exited with code 0, ShipIt installed the new version and launched it, and the rehearsal's guard stopped that launch before Electron loaded, so the relaunched app was not seen running. **Check for Updates…** and an install from one published release to the next have not been exercised. Once an update is downloaded, SIGTERM ends the app at once instead of quitting it, because Squirrel.Mac replaces Electron's signal handling; quit from the menu instead.

### Signing and notarization (macOS)

A release Mac app is signed with Developer ID and notarized by two commands (this route has produced one Developer ID signed 0.7.0 build, which Apple notarized; on it `codesign --verify --deep --strict`, `xcrun stapler validate` and `syspolicy_check distribution` passed, and `spctl -a -vv` reported `source=Notarized Developer ID`, on a Mac where Gatekeeper assessments are off), run from this directory under Node 22 on a Mac with Xcode signed in to the team's developer account (Xcode → Settings → Accounts):

```sh
BLINDDROP_SIGN_IDENTITY=- npm run package
node release-mac.mjs out/BlindDrop-darwin-arm64/BlindDrop.app
```

The first builds the app with an ad hoc signature that carries the hardened runtime and each binary's entitlements. `release-mac.mjs` then wraps that app in an Xcode archive; has `xcodebuild -exportArchive` re-sign every binary with the team's cloud-managed Developer ID certificate, keeping the runtime flag and entitlements, and upload it to Apple's notary service; waits for Apple; exports the notarized app with `xcodebuild -exportNotarizedApp` and staples it; and writes `out/release-mac/BlindDrop.app`, `out/release-mac/BlindDrop-darwin-arm64-<version>.zip` and (in release mode, when the packaged manifest names a repository) `out/release-mac/RELEASES-darwin-arm64.json` for Squirrel.Mac's static JSON feed. Upload both the `.zip` and `RELEASES-darwin-arm64.json` to the GitHub Release. It verifies the app and the copy unpacked from the zip: `codesign --verify --deep --strict`; for every Mach-O file the Developer ID authority, the team, the hardened runtime, a secure timestamp and the intended entitlements; `spctl -a -vv` naming a notarized Developer ID app; `xcrun stapler validate`; and `syspolicy_check distribution`, Apple's check that an app is ready to distribute. None of these opens the downloaded zip on a Mac with Gatekeeper on, which remains a separate check. It stops at the first step that fails and prints Apple's notarization log when Apple rejects the app. The script handles no certificate or credential: Apple keeps the cloud-managed certificate's private key, and Xcode authenticates with its own signed-in account. The app must name the repository updates come from, which the build takes from the `repository` field of the `package.json` above this directory; the script refuses one that does not. `node release-mac.mjs --rehearse APP` runs the same steps with a local Apple Development certificate and no Apple service, and accepts a development build; nothing is notarized, stapled or assessed by Gatekeeper.

`release-mac.mjs` refuses a build whose packaged `package.json` names no repository, because that app would never check for updates. `node release-mac.mjs --no-updates APP` runs the same steps on such a build on purpose: a signed copy of a development build for a developer's own Mac, not a file to publish.

Entitlements are least privilege, the same on every signing route (`entitlements/`): `com.apple.security.cs.allow-jit` for the main executable, whose V8 runs the app and, in Node mode, the agent and guard, and for the Renderer and GPU helpers; none for every other binary. The app declares no camera, microphone, Bluetooth, USB, location or printing access.

Forge's own route is there for anyone with a Developer ID Application certificate in their keychain (it has signed with a development identity only, and has never notarized): `BLINDDROP_SIGN_IDENTITY` names it, and a notarization Keychain profile in `BLINDDROP_NOTARY_KEYCHAIN_PROFILE` (or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`) lets Forge notarize. A failed signature stops the build, and a proof build (`BLINDDROP_PROOF_BUILD=1`) refuses this route: it takes only `-` or an Apple Development identity and no notarization settings. Keep credentials out of source and command logs. Without either route the build is unsigned; a Development or App Store identity is not a direct-download substitute. Verify the produced artifact's signature, notarization and Gatekeeper assessment before labeling it signed/notarized.

## What the app does

On launch the app starts the owner server on a loopback port with a fresh
one-time token, then loads that page in its main window. Neither window can
navigate away from the owner server's origin, and neither can open a new one.

The window uses the macOS unified toolbar (`hiddenInset`) on macOS (real traffic
lights over the page's titlebar) and the standard OS window frame and icon on
Linux and Windows. The app owns the window size and
sets it from the screen the page names — welcome 760×560, unlock 460×520,
vault 1236×818 initially (resizable, minimum 980×640). The workspace's size,
position and maximized state survive lock/unlock and window close/reopen during
the app run. Routine state refresh does not resize or move the window.

`Settings…` (⌘,) opens a second 720×470 window on the same owner server. It has
no parent: requesting a specific tab switches that same window to the tab;
⌘W closes it and nothing else changes, and closing the main window
closes it too while the app remains available in the menu bar.

The application menu is the only App, File, Edit, View, Window and Help menu;
the page draws no menu bar of its own in the app. Workspace menu commands focus or reopen the main window. Lock All calls the owner runtime directly, including with no open window; Settings opens independently.

Commands that require an unlocked workspace are disabled while every vault is
locked. Settings → Security sets the default lock timeout of 1, 5, 15, 30 or 60 minutes
without keyboard/mouse activity anywhere on the Mac, including with no window
open. Off is the default, preserving existing behavior. Agent requests do not
reset the system idle clock. Settings → Vaults → Automatic locking can override the defaults for one vault. Use app defaults removes that override; Lock All and Quit always end access to every vault. Settings → Vaults → Unlock sets a vault to Passphrase, Touch ID or Without asking; nothing reaches the Keychain until one of the last two is chosen, and a vault created or opened under a name starts on Passphrase. An agent's call unlocks a Without asking vault where it asks, with no prompt or window, and that unlock does not become the last unlocked or a recent vault; for a Touch ID vault the app shows the system Touch ID prompt before any window (for a request that names no vault, never for one whose file is missing), and the page never prompts for Touch ID for an agent, except for a request that names no vault while a different Touch ID vault is selected on the Unlock screen. A connection's unlock and Unlock multiple… try Touch ID and Without asking first, and end rather than open their passphrase prompt over a dialog opened meanwhile; an attempt that Lock All cancelled opens no passphrase prompt in any window. The Unlock screen does so on its own only at app launch, and not when an agent's request is waiting; after a lock or in a reopened window it waits, offering Use Touch ID, or Unlock with no passphrase for a Without asking vault. An agent's request waits for the page's own Touch ID attempt; neither that success nor an Unlock multiple… Touch ID or Without asking success discards a passphrase typed for another vault. The Unlock screen moves to the workspace only when its own selected vault is unlocked in the background, and not while the owner is typing or a prompt is open. A cancelled or failed prompt falls back to the passphrase with the reason. Automatic locking does not apply to a Without asking vault, and an automatic lock cancels unlock work only where a vault it locked is involved, so a passphrase typed for another vault stays. Lock All and Quit lock every vault and end Touch ID and Without asking unlocks in progress or waiting; a Touch ID prompt already on screen stays, but a touch on it unlocks nothing. No attempt from before Lock All is joined afterwards or opens a window or a passphrase prompt: an agent still asking opens a Without asking vault again at its next ask, and a Touch ID or Passphrase vault is asked for again by a later request. Lock All also ends the launch window's own attempt. A Touch ID unlock restarts that vault's idle clock.

A startup failure shows a static error and quits rather than opening an unusable window.

Click the monochrome menu-bar icon on macOS (or the system-tray icon on Linux and Windows) to open or focus the main window; right-click for Open BlindDrop, Settings…, Lock All, and Quit BlindDrop. On Linux the tray icon appears only where the desktop shows tray icons; without one (seen on GNOME without a tray extension) there is no icon, the app keeps running after its window closes, and starting BlindDrop again brings the window back. Settings is also reachable from the gear button in the workspace titlebar, the Settings… link on Unlock and Welcome, or `⌘,` (`Ctrl+,` on Linux/Windows). On macOS, Settings → General → Show Dock icon changes Dock visibility immediately and keeps the choice across launches (on by default); hiding the Dock icon switches macOS to menu-bar-only (accessory) mode, which hides the macOS app menu bar while leaving the menu-bar icon and in-window Settings controls available. On Linux, **Open at login** writes and removes `$XDG_CONFIG_HOME/autostart/blinddrop.desktop` (defaulting to `~/.config/autostart/blinddrop.desktop`). Saved sleep/screen-lock choices apply from startup even while no window is open (Electron's screen-lock event is supported on macOS and Windows only; Linux hides **When the screen locks**). The default remains lock-on-sleep on and lock-on-screen-lock off.

## Integrations and recovery

Settings manages only this app's integrations for Claude Code, local Codex, Grok Build (formerly Cursor; its editor and the legacy Cursor CLI, not its terminal app) and Gemini CLI, through each host's own plugin or extension mechanism. The integration's MCP server, `blinddrop agent`, runs as the app's own executable with `ELECTRON_RUN_AS_NODE=1` and the runtime bundled in the app. Its guard hook also runs on the app's executable, so neither needs Node or PATH setup; on Windows no guard hook is installed. The host's configuration holds no URL, port or token, so endpoint and token changes need no host reload. Configured status is distinct from authenticated use; the page shows the managed version and only the one-time steps for a new or updated integration: loading it in the host, approving BlindDrop's tools, and Codex's plugin and hook review. Every launch re-stages an installed integration and moves it to the bundled version, as Update does, so a moved or replaced app keeps working. Unrelated host configuration is preserved. Grok Build `3.33.23` has loaded the staged plugin, skill, and `blinddrop agent` MCP server, and installing, updating and removing the Gemini CLI extension have been run with Gemini CLI; neither a signed-in Grok Build session nor a Gemini CLI session has yet made a call through BlindDrop.

Settings → Sessions shows one row per agent app the integration manager lists (`getIntegrations().hosts`), in its order. **Other agent apps** shows the same MCP server entry the app installs, as a standard `mcpServers` block naming the app's executable and bundled runtime, with **Copy MCP settings**, so an agent app the app does not set up can use BlindDrop without a CLI on PATH.

When an agent calls `request_connection` for a service with no connection, the runtime notifies the app of each new request, and the app comes forward through the function an agent's unlock request uses (`showUnlockRequest`): it shows its main window and refreshes the page's state, with the same focus rules. The page then opens New Connection with the requested template once the workspace is free. A request that arrives before the launch window exists brings the app forward once that window has loaded, as an unlock request does.

Export Encrypted Vault copies one archive. Back Up Setup additionally includes the registry, connection definitions, groups and settings; these remain owner-only plaintext metadata alongside encrypted vaults. It leaves out `quick-unlock.json`, so a restore or another Mac starts with every vault on Passphrase. Restore Setup accepts fresh app configuration, including a preferences-only first launch, and leaves all vaults locked. It replaces those first-launch preferences with the backup's settings but never merges or overwrites existing vault setup data. For a moved or missing registered archive, use Locate file instead.

Appearance follows the saved System, Light or Dark choice in both the page and
native window. Activity shows HTTP status for completed exchanges; a provider
401 is shown as HTTP 401 rather than success. Older records without HTTP status
are labeled Completed. Group rename/removal changes organization only.

## Security

The app's agent endpoint starts with the app, before any unlock, and runs for as
long as the app does. Unlocking a vault makes its connections usable to agents.
Locking a vault makes the connections that need it unavailable; locking every
vault revokes all agent access and replaces the session token; quitting ends
agent access. When an agent's call needs a locked vault, the app first unlocks
its Without asking vaults where the call asks and prompts for its Touch ID
vaults, then shows its main window with the unlock that call still needs,
taking keyboard focus only when none of
its windows already has it (a minimized main window stays minimized while you
work in another BlindDrop window); the passphrase is typed only in the app and never
reaches an agent. Locking also closes affected editors and clears
unsaved credential drafts in both owner windows. Stored secret values remain
hidden in the owner interface. The passphrase is held by the owner server in
the app's main process memory, and is on disk only sealed, for a vault set to
Touch ID or Without asking; the agent endpoint dies with the process, and
the session file it wrote is deleted. There is no daemon and no launch agent:
the app runs only when you open it, Open at login starts it, or an agent's call
starts it, and the vault is reachable only while the app runs and the required
vaults are unlocked. Every launch, including one started by an agent's call or
by Open at login, starts locked; a vault set to Touch ID or Without asking then opens without its passphrase when an agent's call needs it or Unlock selects it at launch, Touch ID after a touch.

Closing the main window leaves the app and its agent access running. Use the
menu-bar icon to reopen the window or quit the app; Quit ends agent access. On
Linux without a tray icon, start BlindDrop again to reopen the window, and quit
with File → Quit.

Both windows run with context isolation on, Node integration off, and the
renderer sandbox on. The page reaches the owner server over loopback HTTP
exactly as the browser does. The preload script adds one bridge,
`window.desktop`, and nothing else: the platform name, the file dialogs for
choosing a vault, the path of a dropped file, Reveal in Finder, Move to Trash,
the screen size and settings-window calls, the menu-command subscription,
native settings, managed integration actions, setup-folder selection,
automatic-update preference actions, and Touch ID and Without asking unlock and
their Settings choice, which return only a status. No `ipcRenderer`, `require` or arbitrary channel
is exposed, and every path the bridge acts on must be absolute.
