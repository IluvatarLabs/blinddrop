# Contributing

Thank you for improving BlindDrop. Start with [README.md](README.md) and the
[user guide](guide/README.md) for what BlindDrop does,
[CONFIGURATION.md](CONFIGURATION.md) for owner and connection behavior, and
[SECURITY.md](SECURITY.md) for the security boundary; [AGENTS.md](AGENTS.md)
holds the working rules that human contributors and coding agents share.
Behavioral changes must agree with those documents, or change them explicitly
in the same change.

BlindDrop is licensed under the [Apache License 2.0](LICENSE). As section 5 of
the license provides, a contribution you submit for inclusion is licensed
under the same terms unless you state otherwise.

## Development setup

Requirements: Node.js 22.13+ on the 22.x line or 23.5+, npm and Git.

```sh
git clone https://github.com/IluvatarLabs/blinddrop.git
cd blinddrop
npm ci
npm run build
node dist/cli.js --help
```

Never commit real credentials, vault archives, use logs, passphrases or session
tokens. `test/fixtures` holds only the generated localhost test certificate
used by the disposable HTTPS receivers.

## Before opening a pull request

```sh
npm run check
npm test
npm pack
npm run check:package
npm run docs:check
```

The test suite runs the real CLI, MCP helper and official SDK clients against
disposable local HTTPS receivers with dummy credentials. The package check
installs the freshly packed tarball into a disposable directory and exercises
its owner CLI, passphrase change, MCP HTTP and streamed SDK workflows without
touching your normal installation. Inspect the tarball contents: it may contain
only `dist/`, `ui/`, `plugin/`, `examples/`, the guides listed in `package.json`,
the license and the third-party notices. `npm run docs:check` checks the
links and anchors of the user guide in `guide/`; `npm run docs` previews it as
a local web page. The desktop app under `desktop/` (macOS, Linux and an
experimental Windows build) has its own manifest and build steps in its
README; it is not part of the npm package. Describe an app archive's
platform, architecture, signing and notarization state exactly as built, and
say where it has not been run.

Three explicit checks contact external services or an installed agent host and
are separate from the offline suite: `node scripts/check-postman.mjs`,
`node scripts/check-agent-host.mjs` and
`node scripts/check-http-host.mjs`. They use published demonstration accounts
or generated fixture credentials only; the two host checks run `claude -p`, so
they need a signed-in Claude Code and use its quota.

## Change discipline

- Keep changes small and scoped to one concern, and explain which failure
  mode a change prevents or which workflow it enables.
- Prefer the smallest standard component, library or pattern that satisfies
  the contract over new abstractions. Reused code keeps its notices in
  [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- A test earns its place by proving a reachable behavior or failure of the
  actual workflow; prefer functional receivers over synthetic mocks.
- Update the guides, help text and examples in the same change when behavior
  or names change. Do not describe untested behavior as supported.
- Keep the existing GUI to its owner-only loopback page and thin desktop
  shell. Apart from `request_connection`, which only opens the owner's
  prefilled new-connection form for a named template, do not add an
  agent-reachable management route, always-on daemon, hosted control plane,
  runtime provider catalogue, sandbox, or MITM certificate authority without
  an accepted change to the documented behavior.
- Include the real commands you ran and their observed results in the pull
  request. Do not report unrun checks as passing.

For security-sensitive reports, follow [SECURITY.md](SECURITY.md) instead of
opening a public issue.
