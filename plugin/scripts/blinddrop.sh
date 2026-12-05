#!/bin/sh
# Runs BlindDrop for this plugin when it is installed from a plugin directory:
# `blinddrop.sh agent` (the MCP server), `blinddrop.sh run --app ...` and
# `blinddrop.sh guard` (the PreToolUse hook). It uses the runtime bundled in
# BlindDrop.app, otherwise the blinddrop CLI on PATH, otherwise it fails with
# where to get BlindDrop. The app's own install writes the bundled runtime's
# paths into the plugin instead and does not use this script.
set -eu

scripts=$(dirname "$0")

for app in /Applications/BlindDrop.app "${HOME-}/Applications/BlindDrop.app"; do
  executable="$app/Contents/MacOS/BlindDrop"
  archive="$app/Contents/Resources/app.asar"
  if [ -f "$executable" ] && [ -x "$executable" ] && [ -f "$archive" ]; then
    if [ "${1-}" = guard ]; then
      exec /usr/bin/env ELECTRON_RUN_AS_NODE=1 "$executable" "$scripts/guard.mjs"
    fi
    exec /usr/bin/env ELECTRON_RUN_AS_NODE=1 "$executable" \
      "$archive/node_modules/blinddrop/dist/cli.js" "$@"
  fi
done

for dir in /usr/lib/blinddrop /opt/BlindDrop "${HOME-}/.local/opt/BlindDrop"; do
  for bin in BlindDrop blinddrop; do
    executable="$dir/$bin"
    archive="$dir/resources/app.asar"
    if [ -f "$executable" ] && [ -x "$executable" ] && [ -f "$archive" ]; then
      if [ "${1-}" = guard ]; then
        exec /usr/bin/env ELECTRON_RUN_AS_NODE=1 "$executable" "$scripts/guard.mjs"
      fi
      exec /usr/bin/env ELECTRON_RUN_AS_NODE=1 "$executable" \
        "$archive/node_modules/blinddrop/dist/cli.js" "$@"
    fi
  done
done

if command -v blinddrop >/dev/null 2>&1; then
  if [ "${1-}" = guard ]; then
    exec node "$scripts/guard.mjs"
  fi
  exec blinddrop "$@"
fi

echo "BlindDrop is not installed. Install BlindDrop: https://github.com/IluvatarLabs/blinddrop/releases/latest" >&2
exit 1
