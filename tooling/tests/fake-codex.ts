import { copyFileSync, chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SERVER = join(
  import.meta.dirname,
  "../../crates/sigo-bots/tests/test_bench/codex_app_server.py",
);

/** A `codex` in `bin` whose turns are runs of the shell script `turn`; the server says what it gets and writes. */
export function installFakeCodex(bin: string, turn: string) {
  copyFileSync(SERVER, join(bin, "codex"));
  chmodSync(join(bin, "codex"), 0o755);
  writeFileSync(join(bin, "turn"), `#!/bin/sh\n${turn}`, { mode: 0o755 });
}

/** A line of such a script: the Bot says `text`, which has no single quote. */
export function says(text: string) {
  const item = { type: "agentMessage", text };
  return `echo '${JSON.stringify({ method: "item/completed", params: { item } })}'`;
}

/** A line of such a script: the Bot calls one of the tools of Sigo. */
export function calls(name: string, args: object) {
  const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
  return `curl -sS -o /dev/null -X POST "$SIGO_MCP_URL" -H "Authorization: Bearer $SIGO_MCP_TOKEN" -d '${JSON.stringify(call)}'`;
}
