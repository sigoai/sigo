import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { ConversationEntry } from "../../../contract.ts";
import { codexLineParser, supportedCodexVersion } from "./codex-rollout.ts";

// Key sets and enum values come from real Codex 0.175 rollouts (paginated history, every line has `ordinal`); the
// free text is synthetic.
const fixture = readFileSync(
  new URL("../../../../test/fixtures/codex-real-shape.jsonl", import.meta.url),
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

  it("reads a Plan-mode question call as its question, and its output as the answer", () => {
    const parse = codexLineParser();
    // Shape per codex-rs request_user_input_spec.rs at rust-v0.177.4; the text is synthetic.
    const call = (questions: unknown[]) =>
      JSON.stringify({
        timestamp: "2026-12-15T03:00:00.000Z",
        type: "response_item",
        payload: {
          type: "function_call",
          name: "request_user_input",
          namespace: "message_user",
          call_id: "call_q",
          arguments: JSON.stringify({ questions }),
        },
      });
    const scope = {
      id: "scope",
      header: "Scope",
      question: "How far?",
      options: [{ label: "Small", description: "One file" }, { label: "Large" }],
    };
    const name = { id: "name", question: "Name it?", options: [{ label: "a" }, { label: "b" }] };
    expect(parse(call([scope, name]))).toEqual({
      kind: "entries",
      entries: [
        {
          id: "call_q",
          kind: "tool_call",
          toolUseId: "call_q",
          tool: "other",
          name: "request_user_input",
          text: "How far?",
          at: "2026-12-15T03:00:00.000Z",
          ask: {
            header: "Scope",
            question: "How far?",
            options: [{ label: "Small", description: "One file" }, { label: "Large" }],
            several: true,
            questions: [
              {
                header: "Scope",
                question: "How far?",
                options: [{ label: "Small", description: "One file" }, { label: "Large" }],
              },
              { question: "Name it?", options: [{ label: "a" }, { label: "b" }] },
            ],
          },
        },
      ],
    });
    const output = (callId: string) =>
      JSON.stringify({
        timestamp: "2026-12-15T03:00:09.000Z",
        type: "response_item",
        payload: { type: "function_call_output", call_id: callId, output: '{"answers":{}}' },
      });
    expect(parse(output("call_q"))).toMatchObject({
      kind: "entries",
      entries: [{ kind: "tool_result", toolUseId: "call_q", status: "done" }],
    });
    // Other calls' outputs, and the other response items, repeat what item_completed says.
    expect(parse(output("call_q")).kind).toBe("ignored");
    expect(parse(output("call_exec")).kind).toBe("ignored");
    expect(
      parse(
        JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant" } }),
      ).kind,
    ).toBe("ignored");
    // A single question is an ordinary ask.
    const single = parse(call([scope]));
    expect(single).toMatchObject({ entries: [{ ask: { question: "How far?" } }] });
    expect(JSON.stringify(single)).not.toContain('"several"');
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

  // Key set of real 0.177.4 `task_complete` records of failed turns; the message is synthetic.
  it("shows a turn that ended in an error as an error row, and a turn that ended well as nothing", () => {
    const complete = (error: unknown) =>
      JSON.stringify({
        timestamp: at(30),
        ordinal: 30,
        type: "event_msg",
        payload: {
          type: "task_complete",
          turn_id: "turn9",
          root_turn_id: "turn9",
          last_agent_message: null,
          started_at: 1,
          completed_at: 2,
          duration_ms: 1000,
          ...(error !== undefined && { error }),
        },
      });
    const parse = codexLineParser();
    expect(
      parse(
        complete({
          message: "unexpected status 403 Forbidden: <html>\n<body>blocked</body>",
          codex_error_info: { http_connection_failed: { http_status_code: 403 } },
        }),
      ),
    ).toEqual({
      kind: "entries",
      entries: [
        {
          id: "turn9:error",
          kind: "notice",
          text: "API error",
          tone: "failed",
          detail: "unexpected status 403 Forbidden: <html>",
          midTurn: true,
          at: at(30),
        },
      ],
    });
    expect(parse(complete(undefined)).kind).toBe("ignored");
    expect(parse(complete(null)).kind).toBe("ignored");
  });

  // Key sets of real 0.177.4 records (a probe with a mock model, 2026-12-14); the text is synthetic.
  const item = (second: number, value: Record<string, unknown>) =>
    JSON.stringify({
      timestamp: at(second),
      ordinal: second,
      type: "event_msg",
      payload: {
        type: "item_completed",
        thread_id: "t1",
        turn_id: "turn1",
        item: value,
        started_at_ms: 1,
        completed_at_ms: 2,
      },
    });
  const asking = (questions: unknown[]) =>
    item(9, {
      type: "AgentMessage",
      id: "call_q1",
      content: [{ type: "Text", text: "Which account?\n- The shared one\n- My own" }],
      phase: "final_answer",
      delivery: "async",
      questions,
    });

  it("keeps the question of Codex's request_user_input_async on its message, answered from its panel", () => {
    const asked = { title: "Which account?", options: ["The shared one", "My own"] };
    expect(parseAll(asking([asked]))).toEqual([
      {
        id: "call_q1",
        kind: "assistant",
        text: "Which account?\n- The shared one\n- My own",
        // Shift+Left opens the panel (`⇧← to answer`), where a digit picks by position.
        ask: {
          question: "Which account?",
          options: [
            { label: "The shared one", keys: ["shift+left", "1"] },
            { label: "My own", keys: ["shift+left", "2"] },
          ],
        },
        at: at(9),
      },
    ]);
    expect(parseAll(asking([{ title: "Which account?", options: null }]))[0]).toMatchObject({
      ask: { question: "Which account?", options: [] },
    });
    // Several questions are answered one after another in the panel, which only the terminal can follow.
    expect(parseAll(asking([asked, { title: "Which region?", options: ["EU"] }]))[0]).toMatchObject(
      {
        ask: {
          question: "Which account?",
          options: [{ label: "The shared one" }, { label: "My own" }],
          several: true,
        },
      },
    );
  });

  it("shows the answer picked in Codex's question panel as the user's message, not its envelope", () => {
    const reply = (text: string) =>
      item(12, {
        type: "UserMessage",
        id: "u2",
        client_id: "c2",
        content: [{ type: "text", text, text_elements: [] }],
      });
    const id = JSON.stringify(["request_user_input_async", "call_q1", 0]);
    const envelope = `<send_user_message_question_reply>\n${JSON.stringify([
      { answer: "My own", question: "Which account?", questionItemId: id },
    ])}\n</send_user_message_question_reply>`;
    expect(parseAll(reply(envelope))).toEqual([
      { id: "u2", kind: "user", text: "My own", at: at(12) },
    ]);
    // Anything else in the envelope stays as written.
    const broken =
      "<send_user_message_question_reply>\nnot json\n</send_user_message_question_reply>";
    expect(parseAll(reply(broken))[0]).toMatchObject({ text: broken });
  });

  it("declares the Codex versions it reads", () => {
    expect(supportedCodexVersion("0.174.0")).toBe(true);
    expect(supportedCodexVersion("0.175.0")).toBe(true);
    expect(supportedCodexVersion("0.173.9")).toBe(false);
    expect(supportedCodexVersion("1.0.0")).toBe(false);
    expect(supportedCodexVersion("nightly")).toBe(false);
  });
});
