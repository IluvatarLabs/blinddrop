# Unlocking, Touch ID, and locking

BlindDrop keeps your secrets encrypted on disk at all times and only decrypts a vault into memory while you have it unlocked.

## Multiple vaults

You can create as many vaults as you need (for example, `personal`, `work`, and `billing`). Each vault is an independent encrypted `.enc` file with its own passphrase and its own lock state.

- **Least-privilege unlock:** Unlocking one vault decrypts only that vault. Other vaults stay encrypted at rest until you unlock them.
- **Connection availability:** A connection is usable only while every vault holding its referenced secrets is unlocked. Locking a vault immediately removes only the connections that depend on it; other connections stay available.
- **Managing vaults:** Use the sidebar to unlock, lock, create, or open vaults, or manage them in **Settings → Vaults**. Removing a vault from BlindDrop only unregisters it — the encrypted file stays on disk (the `default` vault cannot be unregistered).

### Unlocking vaults

Every time BlindDrop starts, all vaults begin **locked**.

- On the Unlock screen, BlindDrop preselects the explicitly requested vault (if launched with `--vault`), otherwise the last vault you unlocked, otherwise the first registered vault whose file exists. Switching the vault dropdown clears any typed passphrase.
- Unlocking any one vault opens the workspace.
- **Unlock multiple…** (on the Unlock screen or in the sidebar when two or more vaults are locked) walks through your selected vaults one passphrase prompt at a time. Each unlocked vault becomes usable right away; **Skip** leaves a vault locked, and **Stop** keeps everything already unlocked.
- **Unlock required vaults** on a locked connection selects just the locked vaults that connection needs and returns you to that connection when done.

### When an agent calls a locked connection

If an agent calls a connection whose vault is locked (or calls `list_connections` while every vault is locked):

1. BlindDrop checks each needed vault's unlock mode (**Without asking** → **Touch ID** → **Passphrase**).
2. If a passphrase is still needed, the desktop app brings its window forward (without stealing keyboard focus if you are already typing in another BlindDrop window) and opens the unlock prompt for that vault.
3. The agent's MCP server (`blinddrop agent`) retries the call once per second for up to **20 seconds**. If you unlock in time, the request proceeds immediately. If you cancel or take longer than 20 seconds, the agent receives `VAULT_LOCKED` without anything being sent upstream and can try again later.

In the browser interface (`blinddrop ui`), unlock requests appear at the page's next refresh (every 15 seconds or when the tab gains focus).

## Unlock modes (desktop app)

In **Settings → Vaults → Unlock**, you can set each vault individually to **Passphrase**, **Touch ID** (macOS only), or **Without asking**:

| Mode | How it unlocks | When to use it |
|---|---|---|
| **Passphrase** *(default)* | Type the vault's passphrase whenever it is locked. BlindDrop keeps no sealed copy of it. | Highest separation; sensitive or production keys. |
| **Touch ID** *(macOS)* | Prompts for a fingerprint touch (on Macs with Touch ID available). Falls back to passphrase if cancelled or unavailable. | Convenient day-to-day unlock with explicit approval per wake/lock. |
| **Without asking** | Unlocks automatically when an agent's call needs it (with no prompt or window), or with a single click on **Unlock** in the window. On Linux, requires a real system keyring, such as GNOME Keyring. | Low-risk development or read-only keys you want agents to reach without interruption. |

To switch a vault to **Touch ID** or **Without asking**, unlock that vault first (Touch ID also asks for one confirming touch).

### How Touch ID and Without asking behave

- **At launch:** Every launch starts locked. The launch window tries Touch ID or Without asking for the selected vault automatically once, unless an agent request is already waiting.
- **After Lock All, automatic lock, or reopening a closed window:** The vault stays locked until you click **Use Touch ID** / **Unlock** or an agent makes a call that needs it.
- **When an agent calls:**
  - Any locked **Without asking** vault the call needs unlocks silently on the spot (without changing your last-used vault).
  - Any locked **Touch ID** vault triggers the system Touch ID prompt before showing the BlindDrop window.
  - Any remaining **Passphrase** vault brings up the BlindDrop window.
- **Fallback:** If Touch ID is cancelled or fails, or the Keychain does not release the sealed passphrase, or decryption fails, BlindDrop falls back to the passphrase prompt and shows why.
- **Changing passphrases or switching back:** Switching a vault back to **Passphrase** or removing the vault deletes its entry from `~/.config/blinddrop/quick-unlock.json`. Changing a vault's passphrase in the app (or unlocking with a new passphrase) re-seals it automatically. Creating or opening a new vault under an existing name always starts on **Passphrase**.

> [!WARNING]
> **Security note on Touch ID and Without asking:**
> - **Keyring storage:** Choosing **Touch ID** (macOS) or **Without asking** seals the vault's passphrase with Electron `safeStorage` (macOS Keychain, a Linux system keyring such as GNOME Keyring, or Windows DPAPI) and writes it to `~/.config/blinddrop/quick-unlock.json` (mode `0600`). On Linux, BlindDrop refuses Chromium's unencrypted `basic_text` fallback and disables **Without asking** when no real system keyring is active. Touch ID is a system prompt in front of that sealed passphrase, not a separate hardware encryption key.
> - **Who can reach these passphrases:** From 0.7.1 BlindDrop accepts no debugger from outside (no `--inspect` or `SIGUSR1`), does not start with a command-line switch it does not use (such as the remote-debugging switches) or with `NODE_DEBUG`, `NODE_COMPILE_CACHE` or `ELECTRON_ENABLE_LOGGING` set, and ignores environment settings that would make it trust another certificate authority. On the Mac, the first start of a signed 0.7.1 replaces the Keychain item an earlier version made, which removes access for the unsigned releases before 0.7.0. macOS releases the new item to any BlindDrop build Iluvatar Labs signed under the app's identifier, and the signed 0.7.0 is one of them and still accepts a debugger, so a program on your account that starts 0.7.0 with `--inspect` could reach these passphrases (reasoned from the signature, not tried). Other routes stay open too: a program on your account can still read BlindDrop's files, make agent calls, and start BlindDrop with an environment it chose; on Linux it can also load its own code into a BlindDrop it starts or attach a debugger to it. Treat these vaults as reachable by programs running under your account. Your agent harness and operating system are responsible for keeping an agent away from BlindDrop's executable and its process memory. Keep sensitive vaults on **Passphrase** if that matters to your setup.
> - **After the upgrade to 0.7.1 (Mac):** Touch ID and Without asking are off once, because the old Keychain item and the passphrases sealed with it were removed. A message names the vaults; turn the choice back on in **Settings → Vaults → Unlock**. Each vault still opens with its passphrase.
> - **Without asking:** Any agent call while **Agent access** is on can open a **Without asking** vault whenever BlindDrop is running (and an agent call can launch BlindDrop if it is quit).
> - **Verification status:** Real hardware Touch ID prompts on a packaged build have not yet been verified end to end.
> - `blinddrop ui` in a browser and the CLI do not support Touch ID or Without asking.

## Automatic locking (desktop app)

Open **Settings → Security** to configure app-wide automatic locking defaults:

- **After inactivity:** `Off` (default), or `1`, `5`, `15`, `30`, or `60` minutes without keyboard or mouse activity anywhere on the computer. Runs even when no BlindDrop window is open. Agent requests do not reset the system idle timer.
- **When the Mac / computer sleeps:** On by default.
- **When the screen locks:** Off by default (macOS and Windows only; hidden on Linux).

### Per-vault overrides

Open **Settings → Vaults → Automatic locking** to let a specific vault either **Use app defaults** or keep a **Custom** policy (which can be stricter or looser than the defaults and does not change if you later change app defaults).

- Automatic locking does **not** apply to vaults set to **Without asking** (because the next agent call would unlock them again). **Lock All** and **Quit** still lock them.
- Unlocking a vault with Touch ID restarts that vault's idle timer on the wall clock so a vault unlocked while the Mac was idle does not lock again immediately.
- When an automatic lock fires, BlindDrop closes editors and clears unsaved credential drafts only for the vaults it actually locked.

## Lock All, closing the window, and Quit

| Action | Shortcut | What happens |
|---|---|---|
| **Close window** | `⌘W` | Hides the window. BlindDrop stays running in the menu bar and agents keep access to unlocked vaults. Click the menu-bar icon (or Dock icon) to reopen. |
| **Lock one vault** | Sidebar lock icon | Locks only that vault, aborts requests currently running, and removes connections that depend on it. |
| **Lock All** | `⌘L` (or menu bar / toolbar) | Locks **every** vault regardless of per-vault settings, aborts running requests, cancels any pending Touch ID / Without asking unlock, and replaces the agent session token. Works even when no window is open or Settings is focused. |
| **Quit BlindDrop** | `⌘Q` (or right-click menu-bar icon → **Quit BlindDrop**) | Locks every vault, stops the local agent endpoint, deletes `session.json`, and exits BlindDrop completely. |

In **Settings → General**, you can also turn on **Open at login** and toggle **Show Dock icon** (hiding the Dock icon switches macOS to menu-bar-only mode, which also hides the macOS app menu bar; Settings and Lock All remain reachable from the Settings gear button in the window, `⌘,`, or right-clicking the menu-bar icon).
