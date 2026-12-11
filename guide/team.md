# BlindDrop Team

BlindDrop Team lets a team keep its API keys on one machine and let every teammate's agent, every CI job and other machines use them, without any of those machines ever holding a key. Removing a person is one command: their pass is refused at once, their running calls stop, and no provider key is rotated. One activity log shows which member used which connection, when, and with what result.

It is the same BlindDrop owner runtime, run by the separate `blinddrop-team` package as a **team host** on an always-on Linux machine or Mac the team already has. Members use the free BlindDrop they already have.

- **Price:** free for one person with any number of their own machines and CI jobs. A team of two or more people pays $8 per person per month, billed yearly; machines are always free. See [Licenses](#licenses).
- **Licenses:** BlindDrop itself, including the member client every teammate uses (`team join`, `agent --team`, `run --app --team`), is open source under the Apache License 2.0. The team host, `blinddrop-team`, is a separate package: source-available under its own license, free for one person and paid for a team. Its source and releases are at https://github.com/IluvatarLabs/blinddrop-team.
- **Nothing hosted by us:** the host runs on your machine and contacts no server of ours; the license is a signed file checked offline.

## How it works

```text
member machine                                 team host (holds the keys)
agent app ─ stdio ─ blinddrop agent --team          blinddrop-team serve
                 │ (pass from team.json)         (owner runtime on 127.0.0.1)
                 ├─ HTTPS ═ your proxy/tunnel ═══┤ pass → member, or 403
                 └─ ssh -L ═══ SSH ═══ sshd ═════┘ the host attaches the key
                                                   └─ HTTPS → the provider
```

- The host listens on `127.0.0.1` only: an **agent port** for members and an **owner page port** for admins. BlindDrop opens no network listener of its own; members reach the agent port through an HTTPS front you already run (the first route below) or an SSH forward (the second).
- Each member has a **pass**: 32 random bytes, stored on the host only as a hash. A member may be limited to named connections.
- A member's machine holds its pass and the route to the host, never a provider key.

## Before you start

- An always-on Linux machine or Mac for the host, with Node.js 22.13 or later (22.x line) or 23.5 or later.
- A dedicated, unprivileged account on it to run the host (below: `blinddrop`). The host keeps its vault, configuration, members and license in that account's `~/.config/blinddrop/`, and writes the running owner page's address file `owner.json` beside it in `~/.config/blinddrop-team/`.
- Members need free BlindDrop: the CLI, or just the app (Mac or Linux).
- Windows is not supported as a host or a member.

## Set up the host

Run as root (or with `sudo`) only where marked.

### 1. Create the service account

On Linux (root):

```sh
sudo useradd --create-home --shell /bin/bash blinddrop
```

On a Mac, create a standard user in System Settings → Users & Groups.

### 2. Install both packages

As that account, download `blinddrop-<version>.tgz` from the BlindDrop release and `blinddrop-team-<version>.tgz` of the same version from the BlindDrop Team release (address above), and install them:

```sh
npm install --global --prefix "$HOME/.local" ./blinddrop-<version>.tgz ./blinddrop-team-<version>.tgz
export PATH="$HOME/.local/bin:$PATH"
blinddrop-team version
```

Both must be the same version; `blinddrop-team` refuses to start beside another BlindDrop version.

### 3. Choose two ports

Pick two free ports, one for the agent listener and one for the owner page. This guide uses `47100` and `47101`.

### 4. Run it as a service

On Linux, a systemd user unit in the service account, `~/.config/systemd/user/blinddrop-team.service`:

```ini
[Unit]
Description=BlindDrop Team host

[Service]
ExecStart=%h/.local/bin/blinddrop-team serve --agent-port 47100 --owner-port 47101 --public-host team.example.ts.net
Restart=on-failure

[Install]
WantedBy=default.target
```

Leave out `--public-host` on the SSH route. Then let it run without a login (root), and start it:

```sh
sudo loginctl enable-linger blinddrop
sudo systemctl --user -M blinddrop@ daemon-reload
sudo systemctl --user -M blinddrop@ enable --now blinddrop-team
sudo journalctl --user -M blinddrop@ -u blinddrop-team -f     # the service log
```

On a Mac, a launchd property list in the service account, `~/Library/LaunchAgents/com.example.blinddrop-team.plist`. launchd does not expand `~`, so replace each `SERVICE_HOME` with that account's home folder (`echo $HOME` as the account):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.example.blinddrop-team</string>
  <key>ProgramArguments</key>
  <array>
    <string>SERVICE_HOME/.local/bin/blinddrop-team</string>
    <string>serve</string>
    <string>--agent-port</string><string>47100</string>
    <string>--owner-port</string><string>47101</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>SERVICE_HOME/blinddrop-team.log</string>
  <key>StandardErrorPath</key><string>SERVICE_HOME/blinddrop-team.log</string>
</dict>
</plist>
```

Setting `Umask` to `63` (octal `0077`) keeps `blinddrop-team.log` readable only by the service account. A LaunchAgent runs while that user is logged in; keep the account logged in on the host.

### 5. Install the license

If you have a license file (one person needs none):

```sh
blinddrop-team license install ./blinddrop-team.license
```

### 6. Open the owner page

From your laptop. The host writes the page's address, with its access token, to `~/.config/blinddrop-team/owner.json`, which only the service account can read:

```sh
ssh -L 47101:127.0.0.1:47101 blinddrop@host.example cat .config/blinddrop-team/owner.json
```

Keep that SSH session open and open the `launchUrl` it prints in your browser. Use `127.0.0.1` exactly as printed, not `localhost`: the page checks its own address. Create and unlock the team's vault, and add the team's keys with the usual forms and templates.

### 7. Set up the route members use

Either [HTTPS](#route-1-https-through-your-own-front) or [SSH](#route-2-ssh-with-a-forward-only-account).

### After a restart

The host starts locked. Members get `VAULT_LOCKED`, and their agents tell them the team host needs an admin. From any SSH session as the service account:

```sh
blinddrop-team unlock      # asks for each locked vault's passphrase, hidden
blinddrop-team lock        # the emergency stop: every member stops at once
```

## Route 1: HTTPS through your own front

Put the agent port, and only the agent port, behind HTTPS you already run, and give the host that name with `--public-host`. Never expose the owner page port.

- **Tailscale Serve** (on the host): `tailscale serve --bg 47100`, then `--public-host` is the machine's tailnet name, such as `team.example.ts.net`.
- **Caddy** (on the host or in front of it), with this site block:

```text
team.example.com {
    reverse_proxy 127.0.0.1:47100
}
```

- **A tunnel** your team already has (Cloudflare Tunnel, ngrok): point it at `http://127.0.0.1:47100` and use its public name.

The host accepts that one name in the `Host` header whether or not the proxy rewrites it. If your front's certificate is signed by your own certificate authority (Caddy's internal CA, a company CA), give it to each invite with `--ca FILE`; members trust it only for calls to the team host.

On this route the pass alone admits anyone who can reach the front: a tailnet limits that to your tailnet; a public tunnel does not.

## Route 2: SSH with a forward-only account

For a team with no HTTPS front. Members' SSH keys never go in the service account: they go in a second account that can only forward to the agent port.

1. Create the account (root): `sudo useradd --create-home --shell /usr/sbin/nologin blinddrop-fwd`.
2. Add this block at the end of `/etc/ssh/sshd_config` (root), with your agent port, then reload sshd (`sudo systemctl reload ssh`):

```text
Match User blinddrop-fwd
    AllowTcpForwarding local
    AllowStreamLocalForwarding no
    PermitOpen 127.0.0.1:47100
    PermitTTY no
    X11Forwarding no
```

3. For each member, add their SSH public key to `~blinddrop-fwd/.ssh/authorized_keys` as one line (`member add` prints it):

```text
command="/bin/false",restrict,port-forwarding,permitopen="127.0.0.1:47100" ssh-ed25519 AAAA… alice@laptop
```

`restrict` alone does not stop a key from running a command, which is why the line also names `command`; the `Match` block keeps a key line typed without `permitopen` limited too. Removing a member's key line is hygiene: an SSH connection already open outlives it. The pass is what removal revokes.

## Add a person

```sh
blinddrop-team member add alice                                   # HTTPS, the --public-host name
blinddrop-team member add alice --https https://team.example.com --ca ./caddy-root.crt
blinddrop-team member add jo --ssh blinddrop-fwd@host.example     # SSH route
```

It prints an **invite**, which is the member's pass: send it over a channel you trust and keep no copy. It also prints what the member does: in the BlindDrop app, Settings → Team, or the two commands in the CLI form and in the form for the Mac app in Terminal.

**With the BlindDrop app** (0.8.0 or later, Mac or Linux), the member opens **Settings → Team**, pastes the invite and clicks **Join**. BlindDrop checks the invite with the team host and saves nothing if the host refuses it or cannot be reached. It then adds the team server to each agent app it finds: Claude Code, Codex, Gemini CLI and Grok Build. If Claude Code or Codex already has a server named `blinddrop-team` that BlindDrop did not add, or Grok Build a plugin of that name, BlindDrop leaves it alone and the page says so: remove it there, then click **Add**. BlindDrop does not check Gemini CLI: its entry of that name is replaced. Start a new agent session to see the team's connections beside your own. The page shows the host's address and route, never the pass. On the SSH route the app uses your default SSH key; to use another key file, join with the CLI's `team join --ssh-key`, as the page says.

**With the CLI**, the member runs, on their machine:

```sh
blinddrop team join
claude mcp add --scope user blinddrop-team -- blinddrop agent --team
```

(or `codex mcp add blinddrop-team -- blinddrop agent --team` for Codex). The first asks for the invite at a hidden prompt (or reads it from standard input when piped): paste it and press Enter. Their agent then sees the team's connections beside their personal ones, and SDKs and command-line tools run with `blinddrop run --app --team CONNECTION -- COMMAND`. That command gives the program a token that works only for that connection and only while the command runs, never the pass.

A member's BlindDrop keeps two team files in `~/.config/blinddrop/`, both mode 0600 and belonging to that machine only (Restore Setup keeps them): `team.json`, the route and the pass, and on the SSH route `team_known_hosts`, the host key from the invite, which the forward checks strictly. Only one team can be joined at a time; joining again with `team join` replaces it.

To leave a team, click **Leave** in **Settings → Team**: it deletes both files and removes the team server from the agent apps the app added it to. With the CLI, delete both files and remove the server with `claude mcp remove --scope user blinddrop-team` or `codex mcp remove blinddrop-team`.

## Add a CI job

```sh
blinddrop-team member add ci-main --machine --allow stripe-test
```

A machine member may use only the connections named with `--allow` (without `--allow`, every connection). Store its invite as a CI secret. A GitHub Actions job on the HTTPS route:

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      # Reach the host: on a tailnet, Tailscale's own action; a public tunnel needs nothing.
      - uses: tailscale/github-action@v3
        with:
          oauth-client-id: ${{ secrets.TS_OAUTH_CLIENT_ID }}
          oauth-secret: ${{ secrets.TS_OAUTH_SECRET }}
          tags: tag:ci
      - run: |
          curl -fsSLO https://github.com/IluvatarLabs/blinddrop/releases/download/v<version>/blinddrop-<version>.tgz
          npm install --global ./blinddrop-<version>.tgz
          printf '%s\n' "$BLINDDROP_TEAM_INVITE" | blinddrop team join
        env:
          BLINDDROP_TEAM_INVITE: ${{ secrets.BLINDDROP_TEAM_INVITE }}
      - run: blinddrop run --app --team stripe-test -- npm test
```

GitHub-hosted runners cannot reach a machine on a home or office network without a tailnet, a public tunnel or a public sshd. On the SSH route the job also needs an SSH key whose line is in the forward-only account, as a second secret.

## Remove a member

```sh
blinddrop-team member remove alice
```

Her next call gets 403 at once and any call she has running is stopped. Nobody else is disturbed and no provider key is rotated. On the SSH route, also delete her key line.

## The log

```sh
blinddrop-team log --member alice
```

prints each call (time, member, connection, result, status) and each refused pass (a removed member's, a lapsed person's, or one that belongs to no member, shown as `-`). A call to an unlocked connection outside a member's `--allow` list is logged under that member as `denied` with `ACCESS_DENIED` (a call to a locked connection outside `--allow` is refused without asking for an unlock or writing a use event). The member client's reachability check before each call is not logged. Refused passes are recorded one entry each up to 10 a minute; beyond that, one entry counts the rest and names any removed members among them, so a public address flooded with bad passes cannot fill the log. The owner page's Activity view shows the same entries with a Member column.

## Licenses

| Installed license | What the host does |
|---|---|
| None | One person and any number of machines. A second person is refused. |
| Valid | Every member works. A person beyond the licensed number is still added, with a warning; `serve`, `member list` and the service log say how many people are over, owed at renewal. The highest number reached is kept. |
| Expiring (last 30 days) | As valid, with a warning. |
| Expired, within 60 days | Every member keeps working; new people beyond the first are refused. |
| Expired more than 60 days ago | Machines and the earliest-added person still on the team keep working; every other person is refused. |
| A changed or damaged file | Counts as none. |

`blinddrop-team license show` shows the installed license. Install a renewed or updated file with `license install` (it refuses an already-lapsed license or an earlier expiry over a valid one unless `--force` is passed); it takes effect at once. Machine members are free and not counted; registering a person as a machine breaks the license terms.

## Back up the host

Use **Back Up Setup** on the owner page; it includes the members and the license file. Restoring brings both back.

## Limits

- **Removal stops future use only.** Data a member already fetched stays fetched, and anything the key let them do at the provider stays done, including minting new credentials where the key's permissions allow it (AWS IAM, admin-scoped tokens). Scope team keys.
- **The reply check is literal.** An API that returns the key in a transformed form defeats it.
- **Admins are not covered.** Anyone with a shell on the host as the service account or root, or with a vault passphrase, can read the keys. Removing an admin means rotating keys.
- **The host is the one place to protect.** Root on it means every key. If it is down, every member's calls fail. After a restart it stays locked until an admin unlocks it.
- **A member pass is a bearer secret.** On the HTTPS route the pass alone admits, from anywhere that can reach your front, until removal. On the SSH route a stolen pass also needs an accepted SSH key; malware on a member's machine usually gets both. A member's `team.json` is readable by their own programs.
- **Passes outlive locks.** A lock stops every call but does not replace the passes; members are revoked by name.
- **Reachability.** Members and CI must reach the host through your tailnet, proxy, tunnel or SSH. Hosted cloud agents can only use the HTTPS route, behind a public address.
- **OAuth sign-in on a headless host.** The sign-in address goes to the service log instead of a browser. Give the connection a fixed callback port, forward that port from your laptop with `ssh -L` during sign-in, and open the address. Or paste a refresh token in the connection form.
- **Missing connections.** Members' agents are not offered `request_connection` for the team host; a person asks an admin.
- **Back Up Setup pauses the host.** While it runs, members' running calls are stopped and new ones get `BUSY`, as for one person today.
- **On the SSH route, a member process killed with `SIGKILL`** can leave its `ssh` forward running; a normal exit or any other signal stops it.
- **Not supported:** Windows hosts and members; Touch ID and Without asking on the host.
