# Vaults, backup, and recovery

Your secrets live in encrypted files on your own computer. There is no cloud sync and no passphrase recovery service, so knowing where your files live and keeping backups matters.

## Where BlindDrop stores its files

By default, BlindDrop keeps its configuration and default vault in `~/.config/blinddrop/` (directory mode `0700`, files mode `0600`):

```text
~/.config/blinddrop/
├── vault.enc               Default encrypted vault (scrypt + AES-256-GCM)
├── vaults.json             Registered vault names and file paths (no passphrases)
├── connections.json        Service origins, auth settings, and secret references (no secret values)
├── groups.json             Owner-side connection groups
├── settings.json           App and page preferences (port, appearance, lock policies)
└── vault.enc.events.jsonl  Activity log (outcomes and HTTP statuses, no keys or bodies)
```

Additional vaults you create or open can live anywhere on disk; `vaults.json` records each vault's name and file path.

Two runtime-only files also appear inside `~/.config/blinddrop/` when active:

- `session.json` — written while **BlindDrop.app** or `blinddrop ui` runs with **Agent access** enabled; holds the local MCP URL, session token, expiry, and usable connection URLs. Deleted automatically on **Quit** or when **Agent access** is turned off.
- `quick-unlock.json` — desktop app only; created only when at least one vault is set to **Touch ID** (macOS) or **Without asking**; holds passphrases sealed via Electron `safeStorage` (macOS Keychain, a Linux system keyring such as GNOME Keyring, or Windows DPAPI). Deleted when all vaults return to **Passphrase**.

> [!NOTE]
> If you use the CLI with a standalone `--vault /path/to/other.enc` file that is not registered in `vaults.json`, its connection definitions live beside it in `/path/to/other.enc.connections.json` and its activity log in `/path/to/other.enc.events.jsonl`. Back up the `.connections.json` sidecar alongside standalone CLI vaults.

## Back up your entire setup

To back up every registered vault together with your connections, groups, and settings (desktop app):

1. Open **Settings** (`⌘,`) → **Vaults**.
2. Under **Setup backup**, click **Back up setup…**.
3. Choose a destination folder name (BlindDrop never overwrites an existing folder).

What **Back up setup…** saves:

- Every registered encrypted vault file (each keeping its own passphrase)
- `vaults.json`, `connections.json`, `groups.json`, and `settings.json`
- `members.json` and `team.license` when present on a [BlindDrop Team](team.md) host

What it excludes:

- `session.json` (live session tokens)
- `quick-unlock.json` (Touch ID / Without asking sealed passphrases)
- `vault.enc.events.jsonl` (Activity log)
- `team.json` and `team_known_hosts` (member-machine team join files)

While the backup collects its files, any agent requests running at that moment are aborted and new agent calls receive `BUSY` without raising an unlock prompt. If any registered vault file is missing or unreadable, the entire backup fails rather than saving an incomplete folder.

## Restore a setup backup

Use **Restore a setup backup** to move your BlindDrop setup to a new Mac or a fresh installation:

1. Open **BlindDrop.app** on the fresh installation (before creating or opening any vault).
2. On the Welcome screen, click **Restore a setup backup** and select your backup folder.

How restore behaves:

- Validates the folder and every encrypted vault envelope before changing anything.
- Copies all vaults into `~/.config/blinddrop/`, rebases their paths in `vaults.json` and `settings.json`, and applies your saved port and **Agent access** preferences.
- Leaves every vault **locked** and resets unlock mode to **Passphrase** (any existing `quick-unlock.json` is deleted).
- Allows restoring even if you changed Appearance or other preferences on first launch (the backup replaces those preferences) or if `integrations/`, `session.json`, or member team files (`team.json`, `team_known_hosts`) already exist (restore preserves `integrations/`, `team.json`, and `team_known_hosts`, and restores `members.json` and `team.license` when present in the backup).
- **Never overwrites or merges existing data:** if vaults, registrations, connections, groups, or unknown files already exist in `~/.config/blinddrop/`, restore refuses.

After restoring, unlock each vault with its original passphrase.

## Export a single encrypted vault

To copy one encrypted `.enc` file byte-for-byte without decrypting it:

- Choose **File → Export Encrypted Vault…**, or open **Settings → Vaults** and click **Export encrypted vault…** next to an unlocked vault.
- BlindDrop refuses to overwrite an existing file and records the export date under **Last vault export**.

Remember that **Export encrypted vault…** copies only that vault's encrypted secrets — not `connections.json`, `vaults.json`, `groups.json`, or `settings.json`. Use **Back up setup…** when you want a complete restorable copy.

## Locate a moved vault file

If you moved or renamed a vault `.enc` file on disk, BlindDrop shows that vault as missing instead of silently creating an empty one.

1. Click **Locate…** next to the missing vault on the Unlock screen, or **Locate file…** in **Settings → Vaults**.
2. Select the moved file (or an encrypted backup of that vault).

BlindDrop checks the file's envelope shape, keeps the vault's registered name and all connection references intact, and asks you to unlock it with its passphrase.

## Change a vault passphrase

### In the Mac app or browser UI

1. Unlock the vault whose passphrase you want to change.
2. Open **Settings → Vaults** and click **Change passphrase…** next to that vault.
3. Enter the current passphrase, then the new passphrase twice, and click **Change**.

If that vault uses **Touch ID** or **Without asking**, BlindDrop re-seals the new passphrase automatically.

### With the CLI

Stop any running CLI `serve` or `run` helpers first, then run:

```sh
blinddrop passwd
```

Pass `--vault /path/to/vault.enc` before `passwd` to target a different vault. Automated launchers can pass descriptors with `--password-fd 3 passwd --new-password-fd 4`.

> [!WARNING]
> **Old backups keep their old passphrase.** Re-encrypting a vault does not change backups you made earlier. If you restore an older backup later, unlock it with the passphrase it had when it was exported.

## If you forget a passphrase

There is **no passphrase recovery bypass** and no reset link. Vault files are encrypted locally with a key derived from your passphrase using `scrypt` (`N=131072`, `r=8`, `p=1`) and `AES-256-GCM`.

If you forgot a vault's passphrase:

- If you have an earlier encrypted backup whose passphrase you remember, click **Forgot the passphrase? → Open a backup…** (or **File → Open vault…**).
- Otherwise, create a new vault and issue new API keys at your providers.

## Activity log

Open **Activity** in the sidebar (or **Settings → Vaults → Open Activity**) to inspect recent requests made through BlindDrop.

- **What is logged:** timestamp, session grant ID, connection name, tool (`execute_http` or `invoke_modal_function`), outcome (`success`, `denied`, `blocked`, `failed`), error code (if any), and HTTP status code (for completed HTTP calls; Modal invocations have no HTTP status). A provider `401` or `500` is shown with its HTTP status so it is not mistaken for success.
- **What is never logged:** passphrases, secret values, session tokens, request bodies, query values, or response bodies.
- **Clearing and location:** Click **Clear** in Activity to truncate `~/.config/blinddrop/vault.enc.events.jsonl`, or click **Reveal in Finder** in **Settings → Vaults** to inspect the file directly. The Activity view reads up to the last 4 MiB of the log; it is a local diagnostic log and is not automatically rotated.
