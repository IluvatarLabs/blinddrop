# Install

Most people should install the **BlindDrop desktop app** (macOS or Linux; an early portable Windows build is also packaged for testers). It bundles its own runtime, so you do not need Node.js, a global command-line tool, or shell `PATH` changes.

An optional command-line package (`blinddrop`) is available for terminal-only setups and headless hosts.

## Mac app (recommended)

**Requirements:** macOS 13 (Ventura) or later on Apple silicon (`arm64`).

1. Download `BlindDrop-darwin-arm64-<version>.zip` from [GitHub Releases](https://github.com/IluvatarLabs/blinddrop/releases/latest).
2. Unzip it and move **BlindDrop.app** into `/Applications`.
3. Open **BlindDrop.app**.

Or install it with [Homebrew](https://brew.sh), which puts the same signed app in `/Applications`:

```sh
brew install --cask iluvatarlabs/tap/blinddrop
```

> [!NOTE]
> **Signed and notarized:** From 0.7.0, **BlindDrop.app** is signed with Developer ID and notarized by Apple. Earlier releases are not; if macOS blocks one of those, see [Troubleshooting](troubleshooting.md#macos-blocks-opening-blinddrop-unidentified-developer).

### Upgrading the Mac app

Your vaults, connections, and settings live in `~/.config/blinddrop/` (or wherever you saved your vault files), outside the app bundle.

1. **Quit** BlindDrop (`⌘Q`, or right-click the menu-bar icon → **Quit BlindDrop**).
2. Replace `BlindDrop.app` in `/Applications` with the new download (with Homebrew: `brew upgrade --cask blinddrop`).
3. Open BlindDrop again.

Every launch starts locked and automatically refreshes any installed agent-app integrations to the new version. After an upgrade from an older version, start a new session in your agent app once.

When you upgrade to 0.7.1, a vault set to **Touch ID** or **Without asking** returns to **Passphrase** once: on its first start the signed app deletes the Keychain item an earlier version made, so that an item an unsigned release made, which any program running that release's Electron could read, is gone; macOS makes a new one the next time you choose Touch ID or Without asking. A message names the vaults; turn the choice back on in **Settings → Vaults → Unlock**. Vaults and passphrases are unchanged.

BlindDrop does not start when `NODE_DEBUG`, `NODE_COMPILE_CACHE` or `ELECTRON_ENABLE_LOGGING` is set in its environment, or when its command line holds a switch it does not use, and says which one to remove (see [Troubleshooting](troubleshooting.md#blinddrop-says-it-did-not-start)).

> [!NOTE]
> **Automatic updates:** Signed Mac releases use Electron's built-in updater against GitHub Releases directly (`RELEASES-darwin-arm64.json`). With **Settings → General → Update automatically** on (the default), BlindDrop checks shortly after launch and once a day, downloads a newer signed release in the background, and offers **Restart to Update** (or **Later** to install the next time you quit); every vault locks before restarting or quitting. You can also check on demand from **BlindDrop → Check for Updates…** whether automatic updates are on or off. Keep the app in `/Applications` so updates can install. Unsigned and development builds never check for updates.

## Linux desktop app (`.deb` / `.zip`)

**Requirements:** Linux `x86_64`. On Ubuntu, use the `.deb` (see the note below).

This is an early build. It has been installed with `apt` and used on one Ubuntu 26.04 desktop (GNOME on Wayland) with Chromium's sandbox on: the window, the tray menu, **Without asking** through GNOME Keyring, and a real Claude Code session. Not yet tested on Linux: other distributions, KDE and X11; a login starting BlindDrop through **Open at login**; automatic locking; KWallet, or a keyring that asks for its password; agent apps other than Claude Code; the tray icon as drawn on screen, and clicks on it; the `.zip` on a desktop; and the unlock window an agent's call brings up.

1. Download `blinddrop_<version>_amd64.deb` from [GitHub Releases](https://github.com/IluvatarLabs/blinddrop/releases/latest).
2. Install it with `apt`:

```sh
sudo apt install ./blinddrop_<version>_amd64.deb
```

3. Launch **BlindDrop** from your application menu or run `blinddrop`.

The tray icon appears only on desktops that show tray icons. Without one (seen on GNOME without a tray extension) there is no icon: BlindDrop keeps running after you close its window, starting BlindDrop again brings the window back, and **File → Quit** quits it.

> [!NOTE]
> **Ubuntu 24.04+ sandbox and keyring notes:** On Ubuntu 24.04 and later, install the `.deb`. The portable `BlindDrop-linux-x64-<version>.zip` does not start there as downloaded: it stops with Chromium's sandbox error (seen on Ubuntu 26.04), because only an installed package gets the root-owned `chrome-sandbox` helper Chromium expects. **Open at login** manages `~/.config/autostart/blinddrop.desktop`. **Without asking** unlock requires a real system keyring (such as GNOME Keyring) and is disabled if only Chromium's unencrypted `basic_text` fallback is available. **When the screen locks** is macOS/Windows only.

## Windows desktop app (early portable `.zip`, untested on Windows)

A portable `BlindDrop-win32-x64-<version>.zip` build is packaged from Linux and **has never been run on Windows**. On Windows, **Settings → Sessions** installs only the skill and the MCP server for an agent app, with no guard hook, and running programs and SDKs through BlindDrop (`run --app`) is not available yet. If you want to test it on Windows 10/11 (`x64`), unzip it, run `BlindDrop.exe` (Windows SmartScreen will prompt on unsigned builds), and report issues on [GitHub Issues](https://github.com/IluvatarLabs/blinddrop/issues).

## Optional CLI

Use the CLI if you prefer terminal commands, run on a headless Linux host, or need `blinddrop serve` or `blinddrop run` without the desktop app.

**Requirements:** Node.js `22.13` or later on the 22.x line, or `23.5` or later, plus `npm`.

1. Download `blinddrop-<version>.tgz` from [GitHub Releases](https://github.com/IluvatarLabs/blinddrop/releases/latest).
2. Install the tarball by its local path (no administrator privileges required):

```sh
npm install --global --prefix "$HOME/.local" ./blinddrop-<version>.tgz
export PATH="$HOME/.local/bin:$PATH"
blinddrop --help
```

Add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile (such as `~/.zshrc` or `~/.bashrc`) to keep `blinddrop` on your `PATH` in new terminals.

> [!WARNING]
> BlindDrop is not published on the npm registry. Always install the downloaded release tarball by its path — do not run `npm install blinddrop` or `npx blinddrop`.

The CLI package also includes the browser-based owner UI (`blinddrop ui`), which opens the same vault and connection manager in your default browser on a local port.

## Platform and license status

| Component | Status |
|---|---|
| Mac app (`BlindDrop.app`) | Apple silicon (`arm64`); signed with Developer ID and notarized by Apple from 0.7.0 |
| Linux desktop app (`.deb` / `.zip`) | `x86_64`; early build, installed and used on one Ubuntu 26.04 desktop (what is not yet tested is listed above); the `.zip` does not start as downloaded on Ubuntu (seen on 26.04) |
| CLI (`blinddrop` tarball) | Tested on macOS `arm64` and Linux `x86_64` |
| Linux interactive terminal prompts & browser auto-launch | Not yet verified |
| Windows desktop app (portable `.zip`) | `win32-x64`; **never run on Windows**; no guard hook or `run --app` on Windows yet |
| Windows CLI | Not verified |

**License:** BlindDrop is open source under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) (see `LICENSE` in the repository; adapted components retain their notices in `THIRD-PARTY-NOTICES.md`).

## Building from source

Contributors who want to build the CLI or Mac app from a source checkout can run `npm ci && npm pack` for the CLI, or follow `desktop/README.md` (requires Node 22 for Electron Forge packaging).

## Uninstall

- **Mac app:** Quit BlindDrop, remove any installed agent integrations from **Settings → Sessions → Remove** (and, if you joined a team, click **Leave** in **Settings → Team**), and drag `BlindDrop.app` to the Trash (with Homebrew: `brew uninstall --cask blinddrop`).
- **Linux app:** Quit BlindDrop, remove integrations from **Settings → Sessions → Remove** (and, if you joined a team, click **Leave** in **Settings → Team**), then run `sudo apt remove blinddrop` (or delete the unzipped folder).
- **Windows app:** Quit BlindDrop, remove integrations from **Settings → Sessions → Remove**, and delete the unzipped folder.
- **CLI:**

```sh
npm uninstall --global --prefix "$HOME/.local" blinddrop
```

Uninstalling removes the app or CLI binary only. Your encrypted vaults and configuration in `~/.config/blinddrop/` are kept until you delete them yourself. So are the desktop app's own settings folder and any key item the app left in the Keychain or system keyring (on the Mac, only if you chose **Touch ID** or **Without asking**).

## Next step

Continue to [Quick start](quick-start.md) to create a vault, add your first service, and run your first authenticated agent call.
