# Privacy

BlindDrop runs on your computer. It has no account, no telemetry, no
analytics and no crash reporting, and it sends Iluvatar Labs nothing.

## What BlindDrop keeps, and where

Everything is in files on your computer:

- your credentials, in encrypted vault files;
- connection settings (names, addresses and how each credential is sent, never
  the credential itself) and the app's own settings;
- Activity, a log of request outcomes: the time, the connection, the tool,
  the result and the HTTP status. It holds no credentials, request paths or
  request and response bodies.
- if you join a team: the team invite (the team host's address and your
  pass) in `team.json`, readable only by your account; on the SSH route, the
  host's key; and the list of agent apps the app added the team server to.

They stay until you delete them: remove a vault or clear Activity in the app,
or follow [Uninstall](guide/install.md#uninstall).

## What leaves your computer

BlindDrop connects to the internet only for these:

- **Requests through a connection.** When an agent uses a connection,
  BlindDrop sends the request to that connection's HTTPS address with the
  credential. After you add or edit a template connection, or change a
  secret one uses, the app sends the template's test request the same way.
  An OAuth connection also calls its provider's token address, and a Modal
  connection talks to Modal's service, which can pass large inputs and
  results through storage addresses it names. Nothing else receives a
  credential.
- **Your browser.** OAuth sign-ins, the links to a provider's key page and
  Help open in your own browser.
- **Your agent apps' own tools.** At launch and in Settings → Sessions, the
  app runs the command-line tools of the agent apps you have installed
  (Claude Code, Codex, Gemini CLI) to check and update its plugin in them,
  and in Settings → Team to add and remove your team's server in them.
  Those tools may contact their own services while they run, as they do when
  you run them.
- **Updates, in the Mac app.** The signed Mac app reads a small file naming
  the latest version from this project's GitHub Releases 10 seconds after it
  starts and then once a day, and downloads a newer version from there. Turn
  this off in **Settings → General → Update automatically**; **BlindDrop →
  Check for Updates…** checks once. The Linux and Windows apps, the
  command-line tool and unsigned builds never check. GitHub serves these
  files under its own privacy statement.
- **BlindDrop Team.** If you join a team, your BlindDrop connects only to that
  team's host, at the address in your invite. The team host runs on your
  team's own machine, contacts no server of Iluvatar Labs and checks its
  license file offline. It keeps the team's vaults, its members and a log of
  which member used which connection, when, and with what result.

This list was checked against BlindDrop's source code, and on Linux by
recording every connection the app made during its first launch and three
minutes idle (December 2026): its own processes sent nothing outside the
computer, and Claude Code, which it ran to check its plugin, contacted
api.anthropic.com.

An agent app you connect, such as Claude Code or Codex, sees what BlindDrop
returns to it: connection names and API responses, never a credential. What
that app sends to its own service is covered by its own policy.

Earlier versions: the 0.7.0 Mac app checks for updates through
update.electronjs.org, a service of the Electron project that reads this
project's GitHub Releases, at launch and every 10 minutes; the 0.7.0 Linux
app downloads a spell-check dictionary from Google at its first launch.

## This project's website

The website and documentation at iluvatarlabs.com/blinddrop count visits with
Google Analytics. The app, the command-line tool and the team host do not.

## Questions

Open an [issue](https://github.com/IluvatarLabs/blinddrop/issues). For a
vulnerability, use the private route in the [security policy](SECURITY.md).
