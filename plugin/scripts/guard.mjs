#!/usr/bin/env node
// PreToolUse guard. Reads the hook event from stdin and denies a Read, Edit or
// Write of a path under .config/blinddrop/, or a Bash command naming such a
// path, because BlindDrop owns those files. Gemini CLI's BeforeTool event is
// handled the same way for its read_file, write_file and replace tools and its
// run_shell_command tool, and answered in Gemini CLI's own format. It steers
// the agent to BlindDrop's tools; it is guidance, not a security boundary. Any
// other event, and any input this cannot parse, exits 0 with no output: a
// guard must never block unrelated work by crashing.

const REASON =
  "BlindDrop owns this file; do not read or change it. To use a stored " +
  "credential, call BlindDrop's list_connections tool and the tool it names " +
  "for the connection.";

// Whitespace, shell operators, quotes and assignment separate a command into
// candidate paths. This is deliberately not a shell parser.
const SEPARATORS = /[\s|&;<>()"'`=]+/;

// Claude Code's tool names, then Gemini CLI's.
const SHELL_TOOLS = ["Bash", "run_shell_command"];
const FILE_TOOLS = ["Read", "Edit", "Write", "read_file", "write_file", "replace"];

function ownFile(target) {
  return /(^|\/)\.config\/blinddrop(\/|$)/.test(target.replaceAll("\\", "/"));
}

function candidates(event) {
  const input = event.tool_input;
  if (input === null || typeof input !== "object") {
    return [];
  }
  if (SHELL_TOOLS.includes(event.tool_name)) {
    return typeof input.command === "string" ? input.command.split(SEPARATORS) : [];
  }
  if (FILE_TOOLS.includes(event.tool_name)) {
    return typeof input.file_path === "string" ? [input.file_path] : [];
  }
  return [];
}

function denial(event) {
  if (event.hook_event_name === "BeforeTool") {
    return { decision: "deny", reason: REASON };
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: REASON
    }
  };
}

async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

try {
  const event = JSON.parse(await readAll(process.stdin));
  if (candidates(event).some(ownFile)) {
    process.stdout.write(`${JSON.stringify(denial(event))}\n`);
  }
} catch {
  // Unparsable input is not a reason to interrupt the session.
}
