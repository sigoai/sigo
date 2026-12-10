import { spawnSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { codexChatHookArgs, codexConfigFingerprint } from "./server/codex-hook.ts";

/** What Codex does with the first `-c`: read the hook command out of the TOML (a basic string is a JSON string). */
function hookCommand(args: readonly string[]): string {
  const match = /command=("(?:[^"\\]|\\.)*")/.exec(args[1] ?? "");
  if (!match?.[1]) throw new Error("no hook command");
  return JSON.parse(match[1]) as string;
}

describe("Codex Chat hook", () => {
  it("fingerprints config the way Codex does (S3: Codex's own fixture, config/src/fingerprint_tests.rs)", () => {
    const fixture = {
      rows: [
        { z: 2, a: 1 },
        { z: 4, a: 3 },
      ],
      nested: { z: "text", a: true },
    };
    expect(codexConfigFingerprint(fixture)).toBe(
      "sha256:a5e4c8fbdbc75d185b0f2b5291bfb2de10e8c523d6c89248876fd78a97c83176",
    );
  });

  it("passes the hook and its trust hash as two -c overrides, as verified against real Codex", () => {
    // Expected value: docs/prototypes/chat-view/codex-hook-trust.mjs `args`, whose output ran with no review prompt.
    expect(codexChatHookArgs("/state/codex-chat/0b7d.json")).toEqual([
      "-c",
      `hooks.SessionStart=[{hooks=[{type="command",command="cat > '/state/codex-chat/0b7d.json.tmp' && mv '/state/codex-chat/0b7d.json.tmp' '/state/codex-chat/0b7d.json'",timeout=10}]}]`,
      "-c",
      'hooks.state={"/<session-flags>/config.toml:session_start:0:0"={trusted_hash="sha256:c95e543b5240daec7ed222e6f5c35efb3624cdce079b3441a14cdbf1e9b8a41a"}}',
    ]);
  });

  it("writes what Codex pipes to the hook into the report file (S1)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sigo codex 'hook' "));
    const report = join(dir, "terminal.json");
    const args = codexChatHookArgs(report);
    if (!args) throw new Error("no args");
    const input = JSON.stringify({
      hook_event_name: "SessionStart",
      source: "startup",
      session_id: "s1",
      transcript_path: "/x.jsonl",
    });
    // Codex runs a command hook through `$SHELL -lc`, with the input as JSON on stdin.
    const run = spawnSync("/bin/sh", ["-lc", hookCommand(args)], { input });
    expect(run.status).toBe(0);
    expect(run.stdout.toString()).toBe("");
    expect(await readFile(report, "utf8")).toBe(input);
  });

  it("gives no hook for a path fish would read differently", () => {
    expect(codexChatHookArgs("/state\\x/report.json")).toBeUndefined();
  });
});
