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

From 0.7.0 the Mac app is signed with Developer ID and notarized by Apple, and
it updates itself from the public repository's GitHub Releases through
update.electronjs.org, checking at launch and every 10 minutes; Electron's
updater (Squirrel.Mac) installs a download only when it is code-signed to
match the running app. Development and unsigned builds never check for
updates. 0.7.0 is the first signed release, so no update has been installed
this way yet.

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
sealed with a key the macOS Keychain releases to the programs on its access
list. Signing the app (from 0.7.0) does not change who can reach that
passphrase in this release. A local program that can start BlindDrop with
debugging or launcher command-line options (for example `--inspect` or
`--remote-debugging-port`), or send the running app the `SIGUSR1` signal, gets
a debugger inside BlindDrop and from there can reach those passphrases and
what is unlocked. A Keychain item created by a release before 0.7.0 keeps the
access it had, which lets any program running that same Electron release read
it. What the Keychain releases, and to which programs, has not been checked on
the signed app. On Linux, a vault set to Without asking keeps its passphrase
sealed with a key kept in your system keyring, and the same debugger route
applies: the installed Linux app accepts `--inspect` and
`--remote-debugging-port` too. Which other programs can read that keyring item
has not been checked. Treat such a vault as reachable by programs running under
your account; as above, the harness and OS are responsible for restricting the
agent's access to the executable and process memory. A Without asking vault
opens for any agent's call while Agent access is on; an agent's call through
the app's integration starts the app when it is not running.
