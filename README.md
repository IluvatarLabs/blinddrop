<p align="center">
  <img src="desktop/assets/app.png" width="96" alt="BlindDrop icon" />
</p>

<h1 align="center">BlindDrop</h1>

<p align="center">
  <strong>Your coding agent uses your API keys without ever seeing them.</strong><br />
  A free, open-source encrypted vault on your own machine. No sandbox, no account, no subscription.
</p>

<p align="center">
  <a href="https://github.com/IluvatarLabs/blinddrop/releases/latest">Download</a> ·
  <a href="#install">Install</a> ·
  <a href="guide/README.md">Documentation</a> ·
  <a href="guide/comparison.md">Comparison</a> ·
  <a href="https://github.com/IluvatarLabs/blinddrop/issues">Issues</a>
</p>

<p align="center">
  <a href="assets/screenshots/connections.png"><img src="assets/screenshots/connections.png" width="920" alt="BlindDrop workspace showing demo connections organized into groups across two vaults" /></a><br />
  <sub>BlindDrop with demo data. No real credentials or connected accounts.</sub>
</p>

## Why BlindDrop

Giving an agent an API key, in a `.env` file, a shell variable or a prompt, gives it a copy that can end up in a transcript, a log or generated code. BlindDrop works like a password manager's autofill for API requests:

- **No tool ever returns a key.** Agents use your connections through BlindDrop's MCP tools, or run SDKs and scripts through BlindDrop's `run --app` command, which BlindDrop gives them and which hands the program only a temporary local token. BlindDrop adds the real credential to the HTTPS request it sends.
- **Replies are checked before the agent sees them.** BlindDrop decodes compressed replies (gzip, deflate, Brotli), drops cookies, and blocks or cuts off a reply that echoes a credential back.
- **Vaults you own, on your machine.** Keys live in local files encrypted with scrypt and AES-256-GCM, each vault with its own passphrase. When an agent needs a locked vault, BlindDrop asks you to unlock it, unless you set that vault to open without asking. Locking or quitting ends access until the next unlock. Services need no changes.

## Install

**Desktop app (recommended).** Download it from the [latest release](https://github.com/IluvatarLabs/blinddrop/releases/latest). The app carries its own runtime, so it needs no Node.js, command-line tool or `PATH` setup.

- **Mac (Apple silicon):** unzip `BlindDrop-darwin-arm64-0.8.0.zip`, move **BlindDrop.app** to Applications and open it, or install it with Homebrew: `brew install --cask iluvatarlabs/tap/blinddrop`. It is signed with Developer ID and notarized by Apple, and checks for updates itself.
- **Linux (`x86_64`, early):** download `blinddrop_0.8.0_amd64.deb` and install it with `sudo apt install ./blinddrop_0.8.0_amd64.deb`. A portable `BlindDrop-linux-x64-0.8.0.zip` is also attached, but it does not start as downloaded on Ubuntu (seen on 26.04), so use the `.deb` there. Used so far on one Ubuntu 26.04 desktop (GNOME on Wayland) with Claude Code; [Install](guide/install.md#linux-desktop-app-deb--zip) lists what is not yet tested on Linux.
- **Windows (`x64`, experimental):** a portable `BlindDrop-win32-x64-0.8.0.zip` that has never been run on Windows. There, agent apps get BlindDrop's tools without the guard hook that steers them away from BlindDrop's own files, and running programs through BlindDrop (`run --app`) is not available yet. Testers are welcome on [Issues](https://github.com/IluvatarLabs/blinddrop/issues).

Each release lists the SHA-256 of its files in `SHA256SUMS.txt`. To check a download, put both in one folder and run `shasum -a 256 -c --ignore-missing SHA256SUMS.txt` there (on Linux, `sha256sum -c --ignore-missing SHA256SUMS.txt`).

Then:

1. **Create a vault** with a passphrase on the Welcome screen.
2. **Add a connection:** choose one of 46 service templates, or Custom, and paste your key. Most templates then test it with one read-only request. **Import .env…** turns standard variables such as `OPENAI_API_KEY` into ready connections in one confirmation.
3. **Connect your agent app** in **Settings → Sessions**: **Install** for Claude Code, Codex, Grok Build or Gemini CLI, or **Copy MCP settings** for another app. Claude Code and Codex have been used with BlindDrop in real sessions on the Mac, and Claude Code on Linux; the others have not yet.
4. **Ask your agent** to use the connection by name. If its vault is locked, BlindDrop brings up the unlock and the agent's call waits up to 20 seconds; after that the agent gets `VAULT_LOCKED` and tries again later. If you have not added a service yet, the agent can ask BlindDrop to open the form for it.

**Command-line package (optional, Mac and Linux).** It needs Node.js 22.13 or later on the 22.x line, or 23.5 or later, and npm. Download `blinddrop-0.8.0.tgz` from the release and install it by its path:

```sh
npm install --global --prefix "$HOME/.local" ./blinddrop-0.8.0.tgz
export PATH="$HOME/.local/bin:$PATH"
blinddrop --help
```

BlindDrop is not published to the npm registry. See [Install](guide/install.md) and [Quick start](guide/quick-start.md) for every step.

## What the agent sees

From a test run with a disposable key against a local server, as the test script summarizes it: the agent's first call is answered, and a reply that echoes the key back is blocked.

```text
-> execute_http GET /v1/account via demo-api
   HTTP 200 {"account":"demo-workspace","plan":"developer","auth_verified":true}

-> execute_http GET /v1/debug/reflect (endpoint echoes Authorization header)
   BLOCKED RESPONSE_BLOCKED: The upstream response contains credential material.
```

## What it can do

- **[46 service templates, Custom and `.env` import](guide/services.md):** OpenAI, Anthropic, GitHub, Stripe, AWS, Google APIs, Cloudflare, Slack, Hugging Face and more, plus keys in headers, query strings, JSON or form fields, Basic authentication, OAuth, JWT bearer exchange, AWS SigV4 and client TLS certificates.
- **[Agent apps](guide/agent-apps.md):** one-click setup for Claude Code, Codex, Grok Build and Gemini CLI, and a copyable MCP entry for any other app.
- **[Programs and SDKs](guide/programs-and-sdks.md):** run scripts and official SDKs, streaming included, through BlindDrop's `run --app` command when they let you set a base URL.
- **[Unlocking and locking](guide/unlocking-and-locking.md):** several vaults with their own passphrases; optional Touch ID on a Mac (not yet tried with a real fingerprint) or no prompt at all (**Without asking**); and locking on sleep, idle or, on Mac and Windows, screen lock.
- **[OAuth sign-ins](guide/oauth.md):** **Save and connect** runs the provider's browser sign-in and keeps the refresh token in your vault.
- **[Backup and recovery](guide/backup-and-recovery.md):** back up your whole setup, restore it on a new machine, or export one encrypted vault. Activity records requests without keys or request bodies.
- **[BlindDrop Team (optional)](guide/team.md):** join a self-hosted team host from **Settings → Team** (or `blinddrop team join`) so teammates and CI jobs use shared connections without holding keys.

## What it does not do

BlindDrop is a local vault and helper, not a sandbox.

- Your agent app and operating system must keep an agent away from `~/.config/blinddrop/`, your unlock input and BlindDrop's memory. Connection definitions there are plain files (they hold no keys), so an agent allowed to edit that folder is outside what BlindDrop protects.
- The API you call receives the real key and must be trusted with it. The reply check looks for the key itself, so it cannot catch a hostile API that disguises a key before echoing it, and BlindDrop cannot stop an agent from misusing what a key allows.
- Fixed-endpoint command-line tools such as `gh`, native database connections, SSH, WebSocket, browser login automation and general gRPC (Modal Functions excepted) are not supported.

See [what BlindDrop does not protect against](guide/overview.md#what-blinddrop-does-not-protect-against) and the [security policy](SECURITY.md).

## Requirements

- **Mac app:** macOS 13 (Ventura) or later on Apple silicon.
- **Linux app:** `x86_64`; on Ubuntu, the `.deb`.
- **Windows app:** `x64`, experimental and untested.
- **Command-line package:** Node.js `^22.13.0 || >=23.5.0` and npm, on macOS or Linux.

## Documentation

- [User guide](guide/README.md): [overview](guide/overview.md), [install](guide/install.md), [quick start](guide/quick-start.md), [adding services](guide/services.md), [agent apps](guide/agent-apps.md), [programs and SDKs](guide/programs-and-sdks.md), [unlocking and locking](guide/unlocking-and-locking.md), [OAuth](guide/oauth.md), [backup and recovery](guide/backup-and-recovery.md), [BlindDrop Team](guide/team.md), [troubleshooting](guide/troubleshooting.md), [reference](guide/reference.md) and [how BlindDrop compares](guide/comparison.md). In a checkout, `npm run docs` shows it as a local web page.
- [Client guide](CLIENTS.md), [configuration reference](CONFIGURATION.md), [plugin](plugin/README.md), [desktop app](desktop/README.md), [Fly.io](FLY.md) and [OAuth](OAUTH.md) references.
- [Changelog](CHANGELOG.md), [privacy](PRIVACY.md), [contributing](CONTRIBUTING.md) and [security policy](SECURITY.md).

## License

BlindDrop is open source under the [Apache License 2.0](LICENSE), free for personal and commercial use. Adapted components keep their [third-party notices](THIRD-PARTY-NOTICES.md).
