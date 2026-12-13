import { spawnSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  codexChatHookArgs,
  codexConfigFingerprint,
  codexPermissionPath,
} from "./server/codex-hook.ts";

/** What Codex does with a hook's `-c`: read the hook command out of the TOML (a basic string is a JSON string). */
function hookCommand(args: readonly string[], index = 1): string {
  const match = /command=("(?:[^"\\]|\\.)*")/.exec(args[index] ?? "");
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

  it("passes both hooks and their trust hashes as -c overrides, as verified against real Codex", () => {
    // SessionStart's hash is docs/prototypes/chat-view/codex-hook-trust.mjs `args`; both hooks ran under Codex 0.177.4
    // with no review prompt, and the overlay still showed (decision 0131).
    expect(codexChatHookArgs("/state/codex-chat/0b7d.json")).toEqual([
      "-c",
      `hooks.SessionStart=[{hooks=[{type="command",command="cat > '/state/codex-chat/0b7d.json.tmp' && mv '/state/codex-chat/0b7d.json.tmp' '/state/codex-chat/0b7d.json'",timeout=10}]}]`,
      "-c",
      `hooks.PermissionRequest=[{hooks=[{type="command",command="cat > '/state/codex-chat/0b7d.permission.json.tmp' && mv '/state/codex-chat/0b7d.permission.json.tmp' '/state/codex-chat/0b7d.permission.json'",timeout=10}]}]`,
      "-c",
      'hooks.state={"/<session-flags>/config.toml:session_start:0:0"={trusted_hash="sha256:c95e543b5240daec7ed222e6f5c35efb3624cdce079b3441a14cdbf1e9b8a41a"},"/<session-flags>/config.toml:permission_request:0:0"={trusted_hash="sha256:de3d3da796d97f2ca230848a04ba11d4b069b885ad16f6ef75d91b3202b15a5f"}}',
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

    // The PermissionRequest hook writes beside it, and prints nothing, so Codex decides as without it.
    const asked = JSON.stringify({ hook_event_name: "PermissionRequest", tool_name: "Bash" });
    const permission = spawnSync("/bin/sh", ["-lc", hookCommand(args, 3)], { input: asked });
    expect(permission.status).toBe(0);
    expect(permission.stdout.toString()).toBe("");
    expect(await readFile(codexPermissionPath(report), "utf8")).toBe(asked);
  });

  it("gives no hook for a path fish would read differently", () => {
    expect(codexChatHookArgs("/state\\x/report.json")).toBeUndefined();
  });
});
