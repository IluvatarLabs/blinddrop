# BlindDrop documentation site

Static HTML documentation built directly from the Markdown files in `guide/` using only Node.js built-ins (no extra packages).

## Commands

Requires Node.js 22 or later. Run from the repository root:

```sh
# Preview locally at http://127.0.0.1:4173/ (re-reads guide/*.md on reload)
node site/build.mjs --serve

# Validate all allowlisted pages, internal links, anchors, and syntax
node site/build.mjs --check

# Build static HTML files to site/dist/ (ready for GitHub Pages)
node site/build.mjs
```

Pass `--port <port>` with `--serve` to change the local port, or `--out <dir>` with the build command to write to another directory. The build replaces the output directory, so `--out` accepts only a new or empty directory or an earlier build of this site (one holding its `.nojekyll` and `search-index.json`); for any other non-empty directory it stops with an error and changes nothing.

`.github/workflows/docs.yml` publishes the built site into the public repository's `gh-pages` branch under `docs/` and then asks GitHub for a Pages build, because a push made with a workflow's own token does not start one. The docs are then served at `/blinddrop/docs/` beside the existing website.
