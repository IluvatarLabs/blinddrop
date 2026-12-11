# Security policy

## Supported versions

Security fixes are applied to the latest released version. Development
snapshots and older versions are not supported release lines.

## Reporting a vulnerability

Use GitHub's **Report a vulnerability** link in the repository Security tab to
send a private report. Include the affected version, operating system, client
(stdio MCP, HTTP MCP or `run`), reproduction steps, impact and any safe
diagnostic output. Do not include real API keys, vault archives, passphrases,
session tokens or use logs. Do not open a public issue for an unpatched
vulnerability.

If private vulnerability reporting is not enabled, contact the maintainers
through the private contact method listed on the owning GitHub organization.
Public issue comments are not a confidential channel.

## Security boundary

BlindDrop is responsible for encrypted storage, restrictive file permissions,
separating owner operations from agent tools, authorized credential use, and
keeping credentials out of its request, response, error and logging paths.
The promise is that stored credentials remain unavailable through its agent
interfaces and those paths, assuming the agent harness and operating system
enforce the configured host permissions and the destination service is
trusted with the credential it receives.

The one agent tool that reaches the owner's side, `request_connection`, takes
only a template id and a reason, brings BlindDrop forward and only opens the
owner's prefilled new-connection form for that template; it never reads or
writes a connection, and the agent cannot choose the address a key the owner
pastes is sent to. The reason is agent text: read it as such before acting on
it.

From 0.7.0 the Mac app is signed with Developer ID and notarized by Apple.
Signed Mac releases update directly from the public repository's GitHub
Releases (`RELEASES-darwin-arm64.json`) through Electron's built-in
`autoUpdater` (Squirrel.Mac), checking daily when **Update automatically** is
on or when the owner chooses **Check for Updates…**; Squirrel.Mac installs a
download only when it is code-signed to match the running app. Development,
unpackaged and unsigned builds have no updater and never check for updates.

The harness and OS are responsible for restricting the agent's access to
owner files, unlock input, the executable and its configuration, process
memory and administrative authority. BlindDrop does not implement a sandbox,
audit harness permissions, or detect an unrestricted agent mode. Literal
reflection checks block a credential echoed by the destination; they do not
defeat arbitrary transformations by a malicious recipient, and they do not
prevent misuse of an authorized API action. Streaming responses release
checked bytes incrementally; a later failure truncates delivery but cannot
recall bytes already delivered.

In the Mac app, a vault set to Touch ID or Without asking keeps its passphrase
sealed with a key the macOS Keychain releases to the programs its access rule
allows. From 0.7.1, on its first start a Developer ID signed BlindDrop deletes
the Keychain item an earlier version made and, once it is gone, the
passphrases sealed with it; the next Touch ID or Without asking choice has
macOS create a new item, and the owner turns the choice back on once. A failed
delete changes nothing and is tried again at the next start. The new item's
rule is the signing requirement of the build that made it, which names Iluvatar
Labs' team and the app's identifier and no version, so macOS releases it to
any BlindDrop build Iluvatar Labs signed under this identifier, the signed
0.7.0 among them. That is reasoned from the requirement; a read by another
version was not tried. What the recreation removes is the access of the
unsigned releases' identity, Electron's own binary, which any program running
that Electron release shared. On a throwaway item, an item created by the
signed app was readable by its main executable and refused to its helpers and
to plain Node.js; the real item on an upgraded install has not been checked.
On Linux, a vault set to Without asking keeps its passphrase sealed with a key
kept in your system keyring; which other programs can read that item has not
been checked. A Without asking vault opens for any agent's call while Agent
access is on; an agent's call through the app's integration starts the app
when it is not running.

What 0.7.1 closes, on a Mac. Tried against 0.7.0, where each was open, and
0.7.1, where it is closed: a debugger inside the app from Node.js inspector
options (`--inspect` and related) or the `SIGUSR1` signal (Electron's
`nodeCliInspect` fuse), from Chromium's remote-debugging switches, or through
the switches that start the app's child processes from another program; trust
in a certificate authority chosen by whoever starts the app, through
`NODE_EXTRA_CA_CERTS` (the `nodeOptions` fuse) or gRPC's
`GRPC_DEFAULT_SSL_ROOTS_FILE_PATH` with a proxy; certificate checks turned off
by `NODE_TLS_REJECT_UNAUTHORIZED` for requests that do not pin them, as a fetch
in 0.7.0's main process showed (the last two, and on Linux `SSL_CERT_FILE`,
`SSL_CERT_DIR` and `NODE_USE_SYSTEM_CA`, from which Node.js would read extra
certificate authorities, are dropped when the app starts; on Ubuntu, with
`NODE_USE_SYSTEM_CA` and `SSL_CERT_FILE` naming the starting program's
certificate authority, 0.7.0 sent a bearer token to a server it signed, and
0.7.1 refused that server with every combination of the three tried); and
`NODE_DEBUG`, with which
Node.js prints each request's headers, credentials included. First seen on a
0.7.1 test build, and closed in 0.7.1: `--js-flags`, `--log-net-log`,
`--proxy-server` and `--enable-logging`, which gave the window's access token
or requests to the starting program; `ELECTRON_ENABLE_LOGGING`, with which
Chromium prints the window's page errors with the window's address and its
access token; `NODE_COMPILE_CACHE`; and a Node.js IPC channel with cluster
worker state (`NODE_CHANNEL_FD`, `NODE_UNIQUE_ID`), with which the starting
program answers for every port the app listens on and receives the window's
address with its token (also seen on stock Electron 44.12.1).

The app does not start, and names the cause, with any command-line switch it
does not use (it accepts its own `--vault` and, on macOS,
`--use-mock-keychain` and the argument macOS itself may add), with
`NODE_DEBUG`, `NODE_COMPILE_CACHE` or `ELECTRON_ENABLE_LOGGING` set, or with
an IPC channel or cluster worker state, because each is read before the app's
code runs. On Linux its message box waits for the ready event, so a start
from the app menu or at login shows it; before that the app takes every switch
it refuses off Chromium's command line, so Chromium does not act on it while
the box waits (a debugging port listened behind the box until this was done),
and the box does not hold the app, so OK or `SIGTERM` ends it (tried on
Ubuntu). Switches Chromium reads before the app's code runs, such as its
logging and V8 flags, still take effect in a refused start, in which the
owner runtime never starts. It also drops `CBOR_EXTRACT_PREBUILD`, which would load a native
add-on from a folder of the starting program's choosing when the Modal SDK
first loads. The other variables checked need nothing more: the `NODE_*` and
`ELECTRON_*` names compiled into the shipped Electron Framework, those Node.js
and Electron document, Chromium's Linux proxy variables and `SSLKEYLOGFILE`,
and every environment read in the app's own packaged code. Chromium's other
variables were not listed from its binary. On a Mac, `HOME` decides which
keychains are searched, so a program that starts BlindDrop with `HOME` set to
a folder it prepared could have a Touch ID or Without asking passphrase sealed
under a Keychain item in keychains of its own: when `HOME` is not your
account's home folder, the app seals no passphrase (as when it is started with
the `--use-mock-keychain` test switch), still tries passphrases sealed
earlier, and Settings → Vaults → Unlock shows Touch ID and Without asking
greyed out with the reason. The system's keychain search list was shown to
follow `HOME` in an ordinary program; BlindDrop's own lookup under a changed
`HOME` was not run. The app's window connects directly, never through a proxy
from the system's settings or, on Linux, the environment (on Ubuntu a
listening proxy named in `http_proxy`, `https_proxy` and `all_proxy`, with
`no_proxy=<-loopback>`, received nothing from 0.7.1 and the window's address
with its token from 0.7.0). The app loads its code only from its `app.asar` archive and, on
macOS, checks the archive
against the hash recorded when it was built. A private certificate authority
for one connection is set by the owner on that connection
(`tls.certificateAuthoritySecret`), not through the environment.

What stays open:

- **The signed 0.7.0.** It can be released the new Keychain item (above) and
  still accepts a debugger, so a program on your account that starts it with
  `--inspect` could unseal Touch ID and Without asking passphrases (reasoned,
  not tried). Keep a vault that must not be reachable this way on Passphrase.
- **A prepared compile cache.** Node.js reads the app's first module from a
  `NODE_COMPILE_CACHE` folder, and accepts an entry it finds there, before the
  refusal above runs (measured). A program that has put compiled code for that
  module in the folder beforehand is not stopped by the refusal.
- **Linux.** A program that starts BlindDrop can load its own code into it
  with `LD_PRELOAD`, or attach a debugger to it, because Ubuntu's default
  allows a program to debug the processes it started. The app cannot prevent
  either. On a Mac with System Integrity Protection on, the hardened runtime
  refuses both; the app's only entitlement is `allow-jit`.
- **A program running as you** can read the app's files, read the agent token
  from `session.json` and make agent calls, and set the environment of a
  BlindDrop it starts; with debugging privileges or administrator rights it
  can read the app's memory. As above, the harness and OS are responsible for
  restricting the agent's access to the executable and process memory.

## BlindDrop Team (the team host)

BlindDrop Team (`blinddrop-team`, a separate, source-available package under
its own license) runs the same owner
runtime as a team host on a machine the team chooses. That machine alone holds
the team's keys; members' agents, CI jobs and other machines call through it
with a member pass, over HTTPS through the team's own proxy, tunnel or
Tailscale, or over an SSH forward. The host's listeners bind `127.0.0.1` only;
BlindDrop opens no network listener and terminates no TLS itself. Its limits:

- **Removal stops future use only.** Data a member already fetched stays
  fetched, and anything a key let the member do at the provider stays done,
  including minting new credentials where the key's permissions allow it (AWS
  IAM, admin-scoped tokens). Scope team keys to what members need.
- **The reply check is literal.** An API that returns the key in a
  transformed form defeats it, as on one machine.
- **Admins are not covered.** Anyone with a shell as the host's service
  account, root on the host, or a vault passphrase can read the keys. Removing
  an admin means rotating keys.
- **The team host is the one place to protect.** If it is down, every
  member's calls fail; it fails closed. After a restart it stays locked until
  an admin unlocks it, and members get `VAULT_LOCKED` meanwhile.
- **A member pass is a bearer secret.** On the HTTPS route the pass alone
  admits, from anywhere that can reach the team's proxy, until the member is
  removed. On the SSH route a stolen pass also needs an SSH key the
  forward-only account accepts; malware on a member's machine usually gets
  both. `team.json`, where a member's BlindDrop keeps the pass, is readable by
  the member's own programs.
- **Member passes outlive locks and the 24-hour limit.** A lock stops every
  member's calls but does not replace their passes; a member is revoked by
  name, with `blinddrop-team member remove`.
- **The license check is readable source.** It decides how many people the
  host admits, not who may read a key; it is not a security control.
