import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { ConversationEntry } from "./contract.ts";
import { codexLineParser, supportedCodexVersion } from "./server/codex-rollout.ts";

// Key sets and enum values come from real Codex 0.175 rollouts (paginated history, every line has `ordinal`); the
// free text is synthetic.
const fixture = readFileSync(
  new URL("../test/fixtures/codex-real-shape.jsonl", import.meta.url),
  "utf8",
);
const at = (second: number) => `2026-12-10T09:00:${String(second).padStart(2, "0")}.000Z`;

function parseAll(text: string): ConversationEntry[] {
  const parse = codexLineParser();
  return text
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      const result = parse(line);
      return result.kind === "entries" ? result.entries : [];
    });
}

describe("Codex rollout", () => {
  it("reads the items Codex completed as Chat entries", () => {
    expect(parseAll(fixture)).toEqual([
      {
        id: "u1",
        kind: "user",
        text: "Run the rollout tests and fix what fails.",
        at: at(2),
      },
      {
        id: "r1",
        kind: "thinking",
        text: "**Planning the run**\n\nTests first, then the parser.",
        at: at(3),
      },
      { id: "a1", kind: "assistant", text: "Running the tests.", at: at(5) },
      {
        id: "x1",
        kind: "tool_call",
        toolUseId: "x1",
        tool: "command",
        name: "exec",
        text: "pnpm vitest run codex-rollout",
        at: at(6),
      },
      {
        id: "x1:result",
        kind: "tool_result",
        toolUseId: "x1",
        status: "done",
        text: "2 passed",
        lineCount: 1,
        exitCode: 0,
        at: at(6),
      },
      {
        id: "x2",
        kind: "tool_call",
        toolUseId: "x2",
        tool: "command",
        name: "exec",
        text: "rg -n spawn_agent src",
        at: at(7),
      },
      {
        id: "x2:result",
        kind: "tool_result",
        toolUseId: "x2",
        status: "failed",
        text: "",
        lineCount: 0,
        exitCode: 1,
        at: at(7),
      },
      {
        id: "f1:0",
        kind: "tool_call",
        toolUseId: "f1:0",
        tool: "edit",
        name: "apply_patch",
        text: "src/rollout.ts",
        file: "/work/app/src/rollout.ts",
        at: at(8),
      },
      {
        id: "f1:0:result",
        kind: "tool_result",
        toolUseId: "f1:0",
        status: "done",
        text: "",
        lineCount: 0,
        hunks: [{ oldStart: 1, newStart: 1, lines: [" keep", "-old", "+new", "+more"] }],
        added: 2,
        removed: 1,
        at: at(8),
      },
      {
        id: "f1:1",
        kind: "tool_call",
        toolUseId: "f1:1",
        tool: "edit",
        name: "apply_patch",
        text: "src/notes.md",
        file: "/work/app/src/notes.md",
        at: at(8),
      },
      {
        id: "f1:1:result",
        kind: "tool_result",
        toolUseId: "f1:1",
        status: "done",
        text: "",
        lineCount: 0,
        hunks: [{ oldStart: 0, newStart: 1, lines: ["+one", "+two"] }],
        added: 2,
        removed: 0,
        at: at(8),
      },
      {
        id: "m1",
        kind: "tool_call",
        toolUseId: "m1",
        tool: "other",
        name: "mcp__github__search_issues",
        text: "rollout",
        input: [
          { key: "query", value: "rollout" },
          { key: "topn", value: "8" },
        ],
        at: at(9),
      },
      {
        id: "m1:result",
        kind: "tool_result",
        toolUseId: "m1",
        status: "done",
        text: "No issues found.",
        lineCount: 1,
        at: at(9),
      },
      {
        id: "w1",
        kind: "tool_call",
        toolUseId: "w1",
        tool: "search",
        name: "WebSearch",
        text: "codex rollout format",
        at: at(10),
      },
      {
        id: "w1:result",
        kind: "tool_result",
        toolUseId: "w1",
        status: "done",
        text: "Rollout files",
        lineCount: 1,
        at: at(10),
      },
      {
        id: "a2",
        kind: "assistant",
        text: "Fixed: the parser reads `ordinal` now.",
        at: at(12),
      },
      { id: "k1", kind: "compaction", text: "", at: at(13) },
      // Codex keeps no partial reply of a stopped turn, only that it was stopped (SIGO-511).
      {
        id: "019b0000-0000-7000-8000-00000000t001:stopped",
        kind: "notice",
        text: "Stopped",
        tone: "stopped",
        at: at(15),
      },
    ]);
  });

  it("tells records it skips on purpose from lines it cannot read", () => {
    const parse = codexLineParser();
    expect(parse('{"timestamp":"t","ordinal":3,"type":"world_state","payload":{}}').kind).toBe(
      "ignored",
    );
    expect(
      parse(
        '{"timestamp":"t","ordinal":4,"type":"event_msg","payload":{"type":"item_completed","item":{"type":"Hologram","id":"h"}}}',
      ).kind,
    ).toBe("unknown");
    expect(parse("{not json").kind).toBe("malformed");
    // Events without an item are skipped, not unreadable: a run of token counts must not make Chat unavailable.
    expect(
      parse(
        '{"timestamp":"t","ordinal":7,"type":"event_msg","payload":{"type":"token_count","info":null}}',
      ).kind,
    ).toBe("ignored");
    // A turn Codex ended for another reason than the user stopping it draws nothing.
    expect(
      parse(
        '{"timestamp":"t","ordinal":6,"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"t2","reason":"replaced"}}',
      ).kind,
    ).toBe("ignored");
    expect(
      parse(
        '{"timestamp":"t","ordinal":5,"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage"}}}',
      ).kind,
    ).toBe("malformed");
  });

  it("declares the Codex versions it reads", () => {
    expect(supportedCodexVersion("0.174.0")).toBe(true);
    expect(supportedCodexVersion("0.175.0")).toBe(true);
    expect(supportedCodexVersion("0.173.9")).toBe(false);
    expect(supportedCodexVersion("1.0.0")).toBe(false);
    expect(supportedCodexVersion("nightly")).toBe(false);
  });
});
