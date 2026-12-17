import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  assistant,
  claude,
  harness,
  home,
  REF,
  SESSION,
  transcript,
  user,
} from "./conversation-channel-test-helpers.ts";

describe("conversation channel", () => {
  it("opens with the latest N entries in transcript order", async () => {
    await writeFile(transcript, user("u1", "one") + assistant("a1", "two") + user("u2", "three"));
    const h = harness(claude);
    h.open();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toEqual({
      id: 1,
      op: "opened",
      conversationId: SESSION,
      entries: [
        { id: "a1", kind: "assistant", text: "two" },
        { id: "u2", kind: "user", text: "three" },
      ],
      more: true,
    });
    h.session.close();
  });

  it("reads the message Claude Code suggests next off its input, and none for other agents (decision 0127)", async () => {
    await writeFile(transcript, user("u1", "one") + assistant("a1", "two"));
    const rule = "─".repeat(40);
    const readScreen = vi.fn(
      async () => `⏺ two\n${rule}\n❯\u00a0run the tests\n${rule}\n  ? for shortcuts`,
    );
    const h = harness(claude, undefined, undefined, { readScreen });
    // Before the conversation is open there is nothing to suggest for, and the screen is not read.
    h.session.receive(JSON.stringify({ id: 1, op: "suggestion", seq: 1 }));
    await vi.waitFor(() => expect(h.sent).toContainEqual({ id: 1, op: "suggestion", seq: 1 }));
    h.open();
    await vi.waitFor(() => expect(h.sent.some((frame) => frame.op === "opened")).toBe(true));
    h.session.receive(JSON.stringify({ id: 1, op: "suggestion", seq: 2 }));
    await vi.waitFor(() =>
      expect(h.sent).toContainEqual({ id: 1, op: "suggestion", seq: 2, text: "run the tests" }),
    );
    expect(readScreen).toHaveBeenCalledExactlyOnceWith(REF, expect.any(AbortSignal));
    h.session.close();

    await mkdir(join(home, "codex-reports"), { recursive: true });
    const codex = harness({ app: "codex", pid: 200 }, undefined, undefined, { readScreen });
    codex.session.receive(JSON.stringify({ id: 1, op: "suggestion", seq: 3 }));
    await vi.waitFor(() => expect(codex.sent).toContainEqual({ id: 1, op: "suggestion", seq: 3 }));
    expect(readScreen).toHaveBeenCalledOnce();
    codex.session.close();
  });

  it("pages earlier entries on request until none are left", async () => {
    await writeFile(
      transcript,
      user("u1", "one") + assistant("a1", "two") + user("u2", "three") + assistant("a2", "four"),
    );
    const h = harness(claude);
    h.open();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    h.session.receive(JSON.stringify({ id: 1, op: "older", seq: 7 }));
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    // One page holds up to 100 entries; the two left fit in it, so nothing earlier remains.
    expect(h.sent[1]).toEqual({
      id: 1,
      op: "older",
      seq: 7,
      entries: [
        { id: "u1", kind: "user", text: "one" },
        { id: "a1", kind: "assistant", text: "two" },
      ],
    });
    h.session.receive(JSON.stringify({ id: 1, op: "older", seq: 8 }));
    await vi.waitFor(() => expect(h.sent).toHaveLength(3));
    expect(h.sent[2]).toEqual({ id: 1, op: "older", seq: 8, entries: [] });
    // A subscription that is not open gets an empty page, not an error.
    h.session.receive(JSON.stringify({ id: 9, op: "older", seq: 1 }));
    await vi.waitFor(() => expect(h.sent).toHaveLength(4));
    expect(h.sent[3]).toEqual({ id: 9, op: "older", seq: 1, entries: [] });
    h.session.close();
  });

  it("follows /clear to the new conversation with a divider, once Claude writes its transcript", async () => {
    await writeFile(transcript, user("u1", "old"));
    const h = harness(claude);
    h.open();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    const next = "99999999-2222-3333-4444-555555555555";
    await writeFile(
      join(home, "sessions", "100.json"),
      JSON.stringify({ pid: 100, sessionId: next }),
    );
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent[1]).toMatchObject({
      id: 1,
      op: "entries",
      entries: [{ id: "new-conversation-1", kind: "new_conversation", text: "" }],
    });
    // The old transcript is no longer followed.
    await appendFile(transcript, user("u2", "late write to the old conversation"));
    const nextTranscript = join(home, "projects", "-work", `${next}.jsonl`);
    await writeFile(nextTranscript, user("n1", "fresh"));
    await vi.waitFor(() => expect(h.sent).toHaveLength(3));
    expect(h.sent[2]).toEqual({
      id: 1,
      op: "entries",
      entries: [{ id: "n1", kind: "user", text: "fresh" }],
    });
    await appendFile(nextTranscript, assistant("n2", "reply"));
    await vi.waitFor(() => expect(h.sent).toHaveLength(4));
    expect(h.sent[3]).toEqual({
      id: 1,
      op: "entries",
      entries: [{ id: "n2", kind: "assistant", text: "reply" }],
    });
    h.session.close();
  });

  it("streams appended entries once, without refresh and without duplicates", async () => {
    await writeFile(transcript, user("u1", "one"));
    const h = harness(claude);
    h.open();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    // A half-written line must not be emitted until it is complete.
    const full = assistant("a1", "reply");
    await appendFile(transcript, full.slice(0, 20));
    await appendFile(transcript, full.slice(20) + user("u1", "dup of first id"));
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent[1]).toEqual({
      id: 1,
      op: "entries",
      entries: [{ id: "a1", kind: "assistant", text: "reply" }],
    });
    h.session.close();
  });

  describe("subagents", () => {
    const agentCall = (uuid: string, toolUseId: string) =>
      JSON.stringify({
        type: "assistant",
        uuid,
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: toolUseId,
              name: "Agent",
              input: { description: "Map records", subagent_type: "Explore", prompt: "brief" },
            },
          ],
        },
      }) + "\n";
    const nestedCall = (uuid: string, command: string) =>
      JSON.stringify({
        type: "assistant",
        uuid,
        isSidechain: true,
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: `${uuid}-t`, name: "Bash", input: { command } }],
        },
      }) + "\n";
    const subagents = () => join(home, "projects", "-work", SESSION, "subagents");
    const writeSubagent = async (id: string, toolUseId: string, lines: string) => {
      await mkdir(subagents(), { recursive: true });
      await writeFile(join(subagents(), `agent-${id}.jsonl`), lines);
      await writeFile(
        join(subagents(), `agent-${id}.meta.json`),
        JSON.stringify({ agentType: "Explore", toolUseId, spawnDepth: 1, finished: false }),
      );
    };
    const nested = (uuid: string, command: string, parent: string) => ({
      id: uuid,
      kind: "tool_call",
      toolUseId: `${uuid}-t`,
      tool: "command",
      name: "Bash",
      text: command,
      parent,
    });

    it("opens with each subagent's tools after the call that started it, not counted as entries", async () => {
      await writeFile(transcript, user("u1", "one") + user("u2", "two") + agentCall("a1", "p1"));
      await writeSubagent("x1", "p1", nestedCall("s1", "rg -n x") + nestedCall("s2", "ls"));
      const h = harness(claude);
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      expect(h.sent[0]).toMatchObject({
        op: "opened",
        entries: [
          { id: "u2", kind: "user" },
          { id: "a1", kind: "tool_call", tool: "agent", agentType: "Explore", text: "Map records" },
          nested("s1", "rg -n x", "p1"),
          nested("s2", "ls", "p1"),
        ],
        more: true,
      });
      // What the subagent does next streams in, still nested.
      await appendFile(join(subagents(), "agent-x1.jsonl"), nestedCall("s3", "pwd"));
      await vi.waitFor(() => expect(h.sent).toHaveLength(2));
      expect(h.sent[1]).toEqual({ id: 1, op: "entries", entries: [nested("s3", "pwd", "p1")] });
      h.session.close();
    });

    it("follows a subagent started while Chat is open, once Claude writes its file", async () => {
      await writeFile(transcript, user("u1", "one"));
      const h = harness(claude);
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      await appendFile(transcript, agentCall("a1", "p2"));
      await vi.waitFor(() => expect(h.sent).toHaveLength(2));
      await writeSubagent("x2", "p2", nestedCall("s1", "rg -n y"));
      await vi.waitFor(() => expect(h.sent).toHaveLength(3));
      expect(h.sent[2]).toEqual({ id: 1, op: "entries", entries: [nested("s1", "rg -n y", "p2")] });
      await appendFile(join(subagents(), "agent-x2.jsonl"), nestedCall("s2", "ls"));
      await vi.waitFor(() => expect(h.sent).toHaveLength(4));
      expect(h.sent[3]).toEqual({ id: 1, op: "entries", entries: [nested("s2", "ls", "p2")] });
      h.session.close();
    });
  });

  it("answers unavailable with a reason instead of guessing", async () => {
    await writeFile(join(home, "sessions", "100.json"), "{not json");
    await writeFile(transcript, user("u1", "one"));
    const h = harness(claude);
    h.open();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "invalid_transcript_file" });
    h.session.close();
  });

  describe("fail safe (ADR-0012)", () => {
    const session = (version: string) =>
      writeFile(
        join(home, "sessions", "100.json"),
        JSON.stringify({ pid: 100, sessionId: SESSION, version }),
      );

    it("opens Chat only for the Claude Code versions the adapter supports", async () => {
      await writeFile(transcript, user("u1", "one"));
      for (const [version, op] of [
        ["2.1.341", "opened"],
        ["2.0.77", "unavailable"],
        ["3.0.0", "unavailable"],
      ] as const) {
        await session(version);
        const h = harness(claude);
        h.open();
        await vi.waitFor(() => expect(h.sent).toHaveLength(1));
        expect(h.sent[0]).toMatchObject(
          op === "opened" ? { op } : { op, reason: "unsupported_agent_version" },
        );
        h.session.close();
      }
    });

    it("makes Chat unavailable when the transcript keeps failing to parse", async () => {
      const garbage = "{not a record\n".repeat(5);
      await writeFile(transcript, user("u1", "one") + garbage);
      const opening = harness(claude);
      opening.open();
      await vi.waitFor(() => expect(opening.sent).toHaveLength(1));
      expect(opening.sent[0]).toEqual({
        id: 1,
        op: "unavailable",
        reason: "unreadable_transcript",
      });
      opening.session.close();

      // A stray bad line is skipped; a run of them while Chat is open ends the conversation the same way.
      await writeFile(transcript, user("u1", "one") + "{not a record\n" + user("u2", "two"));
      const h = harness(claude);
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      expect(h.sent[0]).toMatchObject({ op: "opened" });
      await appendFile(transcript, garbage);
      await vi.waitFor(() => expect(h.sent).toHaveLength(2));
      expect(h.sent[1]).toEqual({ id: 1, op: "unavailable", reason: "unreadable_transcript" });
      // Nothing more streams for it.
      await appendFile(transcript, assistant("a1", "late"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(h.sent).toHaveLength(2);
      h.session.close();
    });
  });

  it("reports a conversation that has not started, then opens it once the agent writes its transcript", async () => {
    const h = harness(claude);
    h.open();
    await vi.waitFor(() => expect(h.sent).toEqual([{ id: 1, op: "not_started" }]));
    // Still waiting a few polls later: one not_started frame, not one per check.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(h.sent).toHaveLength(1);
    await writeFile(transcript, user("u1", "first message"));
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent[1]).toEqual({
      id: 1,
      op: "opened",
      conversationId: SESSION,
      entries: [{ id: "u1", kind: "user", text: "first message" }],
    });
    h.session.close();
  });

  it("offers Claude Code's saved settings before the first message and keeps them until a reply names its own", async () => {
    await writeFile(
      join(home, "settings.json"),
      JSON.stringify({
        model: "sonnet",
        modelSettings: { "claude-sonnet-5-5": { effortLevel: "medium" } },
      }),
    );
    const typed = vi.fn(async (_reference: unknown, _text: string) => "sent" as const);
    const h = harness(claude, typed, undefined, { mayControl: () => true });
    try {
      h.open();
      await vi.waitFor(() =>
        expect(h.sent[0]).toMatchObject({
          op: "not_started",
          config: [
            { id: "model", value: "sonnet" },
            { id: "effort", value: "medium" },
          ],
        }),
      );
      h.session.receive(
        JSON.stringify({ id: 1, op: "set_config", configId: "effort", value: "high", seq: 1 }),
      );
      await vi.waitFor(() => expect(h.sent).toContainEqual({ id: 1, op: "config_set", seq: 1 }));
      expect(typed.mock.calls.map((call) => call[1])).toEqual(["/effort high"]);
      expect(h.sent.findLast((frame) => frame.op === "config")).toMatchObject({
        options: [{ value: "sonnet" }, { value: "high" }],
      });
      await writeFile(transcript, user("u1", "first message"));
      await vi.waitFor(() =>
        expect(h.sent.at(-1)).toMatchObject({
          op: "config",
          options: [{ value: "sonnet" }, { value: "medium" }],
        }),
      );
      expect(h.sent.at(-2)).toMatchObject({ op: "opened", configFollows: true });
    } finally {
      h.session.close();
    }
  });

  it("waits for the agent's session file too, and stops waiting when the subscription closes", async () => {
    await rm(join(home, "sessions", "100.json"));
    const h = harness(claude);
    h.open();
    await vi.waitFor(() => expect(h.sent).toEqual([{ id: 1, op: "not_started" }]));
    h.session.receive(JSON.stringify({ id: 1, op: "close" }));
    await writeFile(
      join(home, "sessions", "100.json"),
      JSON.stringify({ pid: 100, sessionId: SESSION }),
    );
    await writeFile(transcript, user("u1", "one"));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(h.sent).toEqual([{ id: 1, op: "not_started" }]);
    // The closed wait freed its slot: the same id opens again.
    h.open(1);
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent[1]).toMatchObject({ id: 1, op: "opened" });
    h.session.close();
  });

  it("marks shells and other agents not available for Chat", async () => {
    const shell = harness({ app: undefined, pid: 5 });
    shell.open();
    const opencode = harness({ app: "opencode", pid: 6 });
    opencode.open();
    await vi.waitFor(() => expect(shell.sent).toHaveLength(1));
    await vi.waitFor(() => expect(opencode.sent).toHaveLength(1));
    expect(shell.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "not_agent_terminal" });
    expect(opencode.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "unsupported_agent" });
  });
});
