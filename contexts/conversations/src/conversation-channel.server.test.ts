import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decodeConversationsResponse, type ConversationsResponse } from "./contract.ts";
import { runChatBridge } from "./server/chat-bridge.ts";
import { CLAUDE_BUILT_IN_COMMANDS } from "./server/claude-commands.ts";
import {
  createConversationChannelSession,
  type ConversationTerminalFacts,
} from "./server/conversation-channel-session.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";
const REF = { environmentId: "env", coreId: "core", address: "t1" };

const user = (uuid: string, text: string) =>
  JSON.stringify({
    type: "user",
    uuid,
    isSidechain: false,
    message: { role: "user", content: text },
  }) + "\n";
const assistant = (uuid: string, text: string) =>
  JSON.stringify({
    type: "assistant",
    uuid,
    isSidechain: false,
    message: { role: "assistant", content: [{ type: "text", text }] },
  }) + "\n";

let home: string;
let transcript: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "chat-channel-"));
  await mkdir(join(home, "sessions"), { recursive: true });
  await mkdir(join(home, "projects", "-work"), { recursive: true });
  transcript = join(home, "projects", "-work", `${SESSION}.jsonl`);
  await writeFile(
    join(home, "sessions", "100.json"),
    JSON.stringify({ pid: 100, sessionId: SESSION }),
  );
});
afterEach(() => rm(home, { recursive: true, force: true }));

type SessionOptions = Parameters<typeof createConversationChannelSession>[0];

function harness(
  facts: ConversationTerminalFacts | undefined,
  send?: SessionOptions["send"],
  saveImage?: SessionOptions["saveImage"],
  more?: Pick<SessionOptions, "mayControl" | "stop" | "readScreen">,
) {
  const sent: ConversationsResponse[] = [];
  const closed: string[] = [];
  const session = createConversationChannelSession({
    ...more,
    claudeHome: home,
    codexReports: join(home, "codex-reports"),
    bridges: join(home, "bridges"),
    latestCount: 2,
    notStartedPollMs: 20,
    resolveTerminal: async () => facts,
    send,
    saveImage,
    transport: {
      send: (text) => {
        const frame = decodeConversationsResponse(text);
        if (!frame) throw new Error(`invalid server frame: ${text}`);
        sent.push(frame);
      },
      close: (reason) => closed.push(reason),
    },
  });
  const open = (id = 1) => session.receive(JSON.stringify({ id, op: "open", reference: REF }));
  return { sent, closed, session, open };
}

const claude: ConversationTerminalFacts = { app: "claude-code", pid: 100 };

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
    expect(h.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "invalid_session_file" });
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

  describe("Codex", () => {
    beforeEach(() => {
      vi.stubEnv("CODEX_HOME", home);
    });
    afterEach(() => vi.unstubAllEnvs());
    const TOKEN = "6f1c2e0a-3b4d-4c5e-8f70-123456789abc";
    const codexLine = (ordinal: number, type: string, payload: object) =>
      `${JSON.stringify({ timestamp: "2026-12-10T09:00:00.000Z", ordinal, type, payload })}\n`;

    it("has no Chat for a Codex typed into the terminal, which has no hook", async () => {
      const h = harness({ app: "codex", pid: 6 });
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      expect(h.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "not_launched_by_sigo" });
      const forged = harness({ app: "codex", pid: 6, codexChat: "../../somewhere" });
      forged.open();
      await vi.waitFor(() => expect(forged.sent).toHaveLength(1));
      expect(forged.sent[0]).toMatchObject({ reason: "not_launched_by_sigo" });
    });

    it("offers Codex settings and accepts only listed choices before the first message", async () => {
      await writeFile(
        join(home, "models_cache.json"),
        JSON.stringify({
          models: ["sol", "astra"].map((slug) => ({
            slug,
            visibility: "list",
            supported_reasoning_levels: (slug === "sol"
              ? ["low", "high"]
              : ["low", "high", "max"]
            ).map((effort) => ({ effort })),
          })),
        }),
      );
      const typed = vi.fn(async (_reference: unknown, _text: string) => "sent" as const);
      let allowed = false;
      const terminal = { app: "codex", pid: 6, codexChat: TOKEN };
      const h = harness(terminal, typed, undefined, {
        mayControl: () => allowed,
      });
      const choose = async (seq: number, configId: string, value: string, reason?: string) => {
        h.session.receive(JSON.stringify({ id: 1, op: "set_config", configId, value, seq }));
        await vi.waitFor(() =>
          expect(h.sent).toContainEqual(
            reason ? { id: 1, op: "config_failed", seq, reason } : { id: 1, op: "config_set", seq },
          ),
        );
      };
      try {
        h.open();
        await vi.waitFor(() =>
          expect(h.sent[0]).toMatchObject({
            op: "not_started",
            config: [
              { id: "model", value: "Model" },
              { id: "effort", value: "Effort", choices: [{ value: "low" }, { value: "high" }] },
              { id: "permissions", value: ":workspace" },
            ],
          }),
        );
        await choose(1, "permissions", ":workspace", "forbidden");
        allowed = true;
        await choose(2, "effort", "max", "failed");
        await choose(3, "model", "unknown", "failed");
        // Fast successive menu choices can arrive before the terminal finishes the previous one.
        await Promise.all([
          choose(4, "effort", "high"),
          choose(5, "model", "astra"),
          choose(6, "permissions", ":read-only"),
        ]);
        terminal.app = "shell";
        await choose(7, "permissions", ":workspace", "not_open");
        expect(typed.mock.calls.map((call) => call[1])).toEqual([
          "/model --reasoning=high",
          "/model astra --reasoning=high",
          "/permissions :read-only",
        ]);
        expect(h.sent.findLast((frame) => frame.op === "config")).toMatchObject({
          options: [{ value: "astra" }, { value: "high" }, { value: ":read-only" }],
        });
      } finally {
        h.session.close();
      }
    });

    it("waits for the first message, then opens the rollout the hook reported", async () => {
      const reports = join(home, "codex-reports");
      await mkdir(reports);
      const rollout = join(home, "rollout-2026-12-10T09-00-00-s1.jsonl");
      await writeFile(
        rollout,
        codexLine(0, "session_meta", { id: "s1", cwd: "/work", cli_version: "0.175.0" }) +
          codexLine(1, "event_msg", {
            type: "item_completed",
            item: { type: "UserMessage", id: "u1", content: [{ type: "text", text: "hello" }] },
          }),
      );
      const h = harness({ app: "codex", pid: 6, codexChat: TOKEN });
      h.open();
      await vi.waitFor(() =>
        expect(h.sent[0]).toMatchObject({
          id: 1,
          op: "not_started",
          config: [{ id: "permissions", value: ":workspace" }],
        }),
      );
      await writeFile(
        join(home, "models_cache.json"),
        JSON.stringify({ models: [{ slug: "sol", visibility: "list" }] }),
      );
      await vi.waitFor(() =>
        expect(h.sent[1]).toMatchObject({
          op: "config",
          options: [{ id: "model" }, { id: "permissions" }],
        }),
      );
      await writeFile(
        join(reports, `${TOKEN}.json`),
        JSON.stringify({ session_id: "s1", transcript_path: rollout, source: "startup" }),
      );
      await vi.waitFor(() => expect(h.sent).toHaveLength(4));
      expect(h.sent[3]).toMatchObject({
        op: "config",
        options: [{ id: "model" }, { id: "permissions" }],
      });
      expect(h.sent[2]).toEqual({
        id: 1,
        op: "opened",
        configFollows: true,
        conversationId: "s1",
        entries: [{ id: "u1", kind: "user", text: "hello", at: "2026-12-10T09:00:00.000Z" }],
      });
      h.session.close();
    });
  });

  describe("Chat bridge", () => {
    const FAKE_AGENT = fileURLToPath(
      new URL("../test/fixtures/fake-acp-agent.mjs", import.meta.url),
    );
    const bridgeTerminal: ConversationTerminalFacts = { app: "agy", pid: 77 };

    it("waits for the bridge to listen, opens its conversation, and hands messages to it", async () => {
      const typed = vi.fn(async () => "sent" as const);
      const stop = vi.fn(async () => "stopped" as const);
      const h = harness(bridgeTerminal, typed, undefined, { mayControl: () => true, stop });
      h.open();
      await vi.waitFor(() => expect(h.sent).toEqual([{ id: 1, op: "not_started" }]));
      const input = new PassThrough();
      const exited = runChatBridge({
        agent: { app: "agy", name: "Antigravity", command: [process.execPath, FAKE_AGENT] },
        socketPath: join(home, "bridges", "77.sock"),
        cwd: home,
        input,
        output: new PassThrough(),
      });
      await vi.waitFor(() => expect(h.sent).toHaveLength(3), { timeout: 4000 });
      expect(h.sent[1]).toMatchObject({ id: 1, op: "opened", entries: [] });
      // The agent's settings follow the opening (SIGO-512).
      expect(h.sent[2]).toMatchObject({
        id: 1,
        op: "config",
        options: [
          { id: "model", value: "gemini-4-neon" },
          { id: "mode", value: "default" },
        ],
      });

      h.session.receive(JSON.stringify({ id: 1, op: "send", seq: 1, text: "hi" }));
      await vi.waitFor(() => expect(h.sent).toContainEqual({ id: 1, op: "sent", seq: 1 }));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual(
          expect.objectContaining({
            op: "entries",
            entries: [expect.objectContaining({ kind: "user", text: "hi" })],
          }),
        ),
      );
      // Nothing was typed into the terminal: the bridge took the message.
      expect(typed).not.toHaveBeenCalled();
      // The bridge stops its turn itself, through ACP (SIGO-512); core's stop key is not pressed.
      h.session.receive(JSON.stringify({ id: 1, op: "stop", seq: 2 }));
      await vi.waitFor(() => expect(h.sent).toContainEqual({ id: 1, op: "stopped", seq: 2 }));
      expect(stop).not.toHaveBeenCalled();
      // A setting switched from Chat: the new settings arrive first, then the answer.
      h.session.receive(
        JSON.stringify({ id: 1, op: "set_config", seq: 4, configId: "mode", value: "plan" }),
      );
      await vi.waitFor(() => expect(h.sent).toContainEqual({ id: 1, op: "config_set", seq: 4 }));
      const updated = h.sent.findLastIndex((frame) => frame.op === "config");
      expect(h.sent[updated]).toMatchObject({ options: [{}, { id: "mode", value: "plan" }] });
      expect(updated).toBeLessThan(h.sent.findIndex((frame) => frame.op === "config_set"));
      // The `/` menu lists the bridge agent's own commands.
      h.session.receive(JSON.stringify({ id: 1, op: "commands", seq: 3 }));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({
          id: 1,
          op: "commands",
          seq: 3,
          commands: [
            { name: "compact", description: "Compact the conversation" },
            { name: "review", description: "Review the changes", hint: "what to review" },
          ],
        }),
      );
      h.session.close();
      input.end();
      expect(await exited).toBe(0);
    });

    it("refuses a message, Stop or a setting from a device that may only watch", async () => {
      const input = new PassThrough();
      const exited = runChatBridge({
        agent: { app: "agy", name: "Antigravity", command: [process.execPath, FAKE_AGENT] },
        socketPath: join(home, "bridges", "77.sock"),
        cwd: home,
        input,
        output: new PassThrough(),
      });
      const h = harness(bridgeTerminal, async () => "sent", undefined, { mayControl: () => false });
      h.open();
      // The bridge may not listen yet, so the subscription can start as not started.
      await vi.waitFor(
        () => expect(h.sent).toContainEqual(expect.objectContaining({ op: "opened" })),
        {
          timeout: 4000,
        },
      );
      h.session.receive(JSON.stringify({ id: 1, op: "send", seq: 2, text: "hi" }));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 1, op: "send_failed", seq: 2, reason: "forbidden" }),
      );
      h.session.receive(JSON.stringify({ id: 1, op: "stop", seq: 3 }));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 1, op: "stop_failed", seq: 3, reason: "forbidden" }),
      );
      h.session.receive(
        JSON.stringify({ id: 1, op: "set_config", seq: 4, configId: "mode", value: "plan" }),
      );
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 1, op: "config_failed", seq: 4, reason: "forbidden" }),
      );
      h.session.close();
      input.end();
      await exited;
    });

    it("shows a signed-out bridge as unavailable, and opens its conversation once it is signed in", async () => {
      const input = new PassThrough();
      const exited = runChatBridge({
        agent: {
          app: "agy",
          name: "Antigravity",
          command: [process.execPath, FAKE_AGENT, "--signed-out"],
        },
        socketPath: join(home, "bridges", "77.sock"),
        cwd: home,
        input,
        output: new PassThrough(),
      });
      const h = harness(bridgeTerminal);
      h.open();
      await vi.waitFor(
        () =>
          expect(h.sent).toContainEqual({ id: 1, op: "unavailable", reason: "agent_signed_out" }),
        { timeout: 4000 },
      );
      await writeFile(join(home, "signed-in"), "");
      input.write("\n");
      await vi.waitFor(
        () => expect(h.sent).toContainEqual(expect.objectContaining({ op: "opened" })),
        { timeout: 4000 },
      );
      h.session.close();
      input.end();
      await exited;
    });

    it("hands a pasted image to a bridge whose agent takes images, and refuses images otherwise", async () => {
      const upload = (id: number) =>
        JSON.stringify({
          id: 1,
          op: "image",
          seq: id,
          type: "image/png",
          total: 3,
          offset: 0,
          data: Buffer.from("png").toString("base64"),
          last: true,
        });
      // Host daemon checks the caller and the image, then hands it to the agent when there is one.
      const saveImage: SessionOptions["saveImage"] = async (
        _reference,
        type,
        bytes,
        _signal,
        agent,
      ) => (agent ? agent(type, bytes) : { path: "'/tmp/sigo-chat.png'" });
      for (const [flags, opened, answer] of [
        [["--images"], {}, { op: "image_saved", path: "[Image 1]" }],
        [[], { images: false }, { op: "image_failed", reason: "unavailable" }],
      ] as const) {
        const input = new PassThrough();
        const exited = runChatBridge({
          agent: {
            app: "agy",
            name: "Antigravity",
            command: [process.execPath, FAKE_AGENT, ...flags],
          },
          socketPath: join(home, "bridges", "77.sock"),
          cwd: home,
          input,
          output: new PassThrough(),
        });
        const h = harness(bridgeTerminal, undefined, saveImage);
        h.open();
        await vi.waitFor(
          () => expect(h.sent).toContainEqual(expect.objectContaining({ op: "opened" })),
          { timeout: 4000 },
        );
        const frame = h.sent.find((sent) => sent.op === "opened");
        expect(frame && "images" in frame ? { images: frame.images } : {}).toEqual(opened);
        h.session.receive(upload(7));
        await vi.waitFor(() => expect(h.sent).toContainEqual({ id: 1, seq: 7, ...answer }));
        h.session.close();
        input.end();
        await exited;
      }
    });

    it("has no Chat for Antigravity's own TUI, which runs without the bridge", async () => {
      const h = harness({ app: "antigravity", pid: 78 });
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      expect(h.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "not_launched_by_sigo" });
    });
  });

  it("never maps a terminal on a remote machine to a local transcript", async () => {
    await writeFile(transcript, user("u1", "one"));
    // Same pid as a local Claude session: mapping it here would show an unrelated conversation.
    const h = harness({ ...claude, remoteMachine: true });
    h.open();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "remote_machine" });
  });

  it("keeps the opening frame under the message limit when entries are large", async () => {
    const big = "x".repeat(400 * 1024);
    await writeFile(transcript, assistant("a1", big) + assistant("a2", big) + assistant("a3", big));
    const h = harness(claude);
    h.open();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    const opened = h.sent[0];
    // The harness decodes every frame, so an oversized one would have thrown; only the newest that fit are sent.
    expect(opened?.op === "opened" && opened.entries.map(({ id }) => id)).toEqual(["a2", "a3"]);
    h.session.close();
  });

  it("reports an unknown terminal and ends the channel on an invalid frame", async () => {
    const h = harness(undefined);
    h.open(3);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toEqual({ id: 3, op: "error", code: "terminal_not_found" });
    h.session.receive("not json");
    expect(h.closed).toEqual(["protocol_error"]);
  });

  it("answers a request it does not know as unsupported and keeps the channel; a malformed known one still ends it", async () => {
    const h = harness(undefined);
    h.session.receive(JSON.stringify({ id: 4, op: "from_the_future", seq: 9, extra: true }));
    h.session.receive(JSON.stringify({ id: 5, op: "from_the_future" }));
    expect(h.sent).toEqual([
      { id: 4, op: "unsupported", seq: 9 },
      { id: 5, op: "unsupported" },
    ]);
    expect(h.closed).toEqual([]);
    h.session.receive(JSON.stringify({ id: 6, op: "send", seq: 1 }));
    expect(h.closed).toEqual(["protocol_error"]);
  });

  it("does not run out of subscriptions after many unavailable opens", async () => {
    await writeFile(join(home, "sessions", "100.json"), "{not json");
    await writeFile(transcript, user("u1", "one"));
    const h = harness(claude);
    // One at a time: concurrent opens are capped separately, this checks that finished opens free their slot.
    for (let id = 1; id <= 10; id += 1) {
      h.open(id);
      await vi.waitFor(() => expect(h.sent).toHaveLength(id));
    }
    expect(h.sent.every((frame) => frame.op === "unavailable")).toBe(true);
    // The session file becomes readable; the same channel can now open the conversation.
    await writeFile(
      join(home, "sessions", "100.json"),
      JSON.stringify({ pid: 100, sessionId: SESSION }),
    );
    h.open(11);
    await vi.waitFor(() => expect(h.sent).toHaveLength(11));
    expect(h.sent[10]).toMatchObject({ id: 11, op: "opened" });
    h.session.close();
  });

  describe("slash commands", () => {
    it("lists the built-ins, then the user's own commands and skills, the project's first", async () => {
      const project = join(home, "work");
      await writeFile(
        join(home, "sessions", "100.json"),
        JSON.stringify({ pid: 100, sessionId: SESSION, cwd: project }),
      );
      await mkdir(join(project, ".claude", "commands", "ops"), { recursive: true });
      await writeFile(
        join(project, ".claude", "commands", "ops", "deploy.md"),
        "---\ndescription: Ship to staging\n---\nDeploy $ARGUMENTS\n",
      );
      await mkdir(join(home, "commands"), { recursive: true });
      await writeFile(join(home, "commands", "deploy.md"), "# Deploy everywhere\n");
      await writeFile(
        join(home, "commands", "standup.md"),
        "# Write my standup\n\nFrom git log.\n",
      );
      await mkdir(join(home, "skills", "tidy"), { recursive: true });
      await writeFile(
        join(home, "skills", "tidy", "SKILL.md"),
        "---\nname: tidy\ndescription: >\n  Clean up imports\n  and dead code\n---\nBody\n",
      );
      await mkdir(join(home, "skills", "internal"), { recursive: true });
      await writeFile(
        join(home, "skills", "internal", "SKILL.md"),
        "---\nname: internal\ndescription: Model only\nuser-invocable: false\n---\n",
      );
      const h = harness(claude);
      h.open();
      h.session.receive(JSON.stringify({ id: 1, op: "commands", seq: 4 }));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual(expect.objectContaining({ op: "commands", seq: 4 })),
      );
      const reply = h.sent.find((frame) => frame.op === "commands");
      const commands = reply?.op === "commands" ? reply.commands : [];
      expect(commands[0]).toEqual({ name: "clear", description: "Start a new conversation" });
      expect(commands).toContainEqual(expect.objectContaining({ name: "model", terminal: true }));
      expect(commands.slice(CLAUDE_BUILT_IN_COMMANDS.length)).toEqual([
        { name: "deploy", description: "Ship to staging" },
        { name: "standup", description: "Write my standup" },
        { name: "tidy", description: "Clean up imports and dead code" },
      ]);
      h.session.close();
    });

    it("lists nothing for a terminal that is not Claude Code", async () => {
      const h = harness({ app: undefined, pid: undefined });
      h.session.receive(JSON.stringify({ id: 2, op: "commands", seq: 1 }));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 2, op: "commands", seq: 1, commands: [] }),
      );
      h.session.close();
    });
  });

  describe("pasted images", () => {
    const slice = (seq: number, offset: number, text: string, last = false, id = 1) =>
      JSON.stringify({
        id,
        op: "image",
        seq,
        type: "image/png",
        total: 6,
        offset,
        data: Buffer.from(text).toString("base64"),
        ...(last && { last }),
      });

    it("puts the slices together in order, saves the image once and answers with its path", async () => {
      await writeFile(transcript, user("u1", "one"));
      const saveImage = vi.fn(async () => ({ path: "'/tmp/sigo-chat.png'" }));
      const h = harness(claude, undefined, saveImage);
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      h.session.receive(slice(5, 0, "abc"));
      h.session.receive(slice(5, 3, "def", true));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({
          id: 1,
          op: "image_saved",
          seq: 5,
          path: "'/tmp/sigo-chat.png'",
        }),
      );
      expect(saveImage).toHaveBeenCalledOnce();
      expect(saveImage).toHaveBeenCalledWith(
        REF,
        "image/png",
        Buffer.from("abcdef"),
        expect.any(AbortSignal),
      );
      h.session.close();
    });

    it("fails a slice out of order, drops a cancelled upload quietly, and refuses what is not open", async () => {
      await writeFile(transcript, user("u1", "one"));
      const saveImage = vi.fn(async () => ({ path: "x" }));
      const h = harness(claude, undefined, saveImage);
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      h.session.receive(slice(1, 0, "abc"));
      h.session.receive(slice(1, 4, "ef", true));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 1, op: "image_failed", seq: 1, reason: "failed" }),
      );
      h.session.receive(slice(2, 0, "abc"));
      h.session.receive(JSON.stringify({ id: 1, op: "image_cancel", seq: 2 }));
      h.session.receive(slice(2, 3, "def", true));
      h.session.receive(slice(3, 0, "abc", false, 9));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 9, op: "image_failed", seq: 3, reason: "not_open" }),
      );
      expect(h.sent.filter((frame) => "seq" in frame && frame.seq === 2)).toEqual([]);
      expect(saveImage).not.toHaveBeenCalled();
      h.session.close();
    });

    it("refuses images when this caller cannot save them", async () => {
      await writeFile(transcript, user("u1", "one"));
      const h = harness(claude);
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      h.session.receive(slice(1, 0, "abc"));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 1, op: "image_failed", seq: 1, reason: "forbidden" }),
      );
      h.session.close();
    });
  });

  describe("sending", () => {
    const message = (id: number, seq: number, text: string) =>
      JSON.stringify({ id, op: "send", seq, text });

    it("types into the terminal of an open subscription and answers by seq", async () => {
      await writeFile(transcript, user("u1", "one"));
      const send = vi.fn(async () => "sent" as const);
      const h = harness(claude, send);
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      h.session.receive(message(1, 7, "add a retry\nwith backoff"));
      await vi.waitFor(() => expect(h.sent).toContainEqual({ id: 1, op: "sent", seq: 7 }));
      expect(send).toHaveBeenCalledWith(REF, "add a retry\nwith backoff", expect.any(AbortSignal));
      h.session.close();
    });

    it("sends the first message while the agent has no conversation yet", async () => {
      const send = vi.fn(async () => "sent" as const);
      const h = harness(claude, send);
      h.open();
      await vi.waitFor(() => expect(h.sent).toEqual([{ id: 1, op: "not_started" }]));
      h.session.receive(message(1, 1, "hello"));
      await vi.waitFor(() => expect(h.sent).toContainEqual({ id: 1, op: "sent", seq: 1 }));
      h.session.close();
    });

    it("refuses a subscription that is not open, and passes failures through", async () => {
      const send = vi.fn(async () => "blocked" as const);
      const h = harness({ app: undefined, pid: undefined }, send);
      h.session.receive(message(3, 1, "hi"));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 3, op: "send_failed", seq: 1, reason: "not_open" }),
      );
      // A plain shell ends its subscription as unavailable, so it can never receive a message.
      h.open(4);
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual(expect.objectContaining({ id: 4, op: "unavailable" })),
      );
      h.session.receive(message(4, 2, "hi"));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 4, op: "send_failed", seq: 2, reason: "not_open" }),
      );
      expect(send).not.toHaveBeenCalled();
      h.session.close();
    });

    it("reports a blocked agent, no sender as forbidden, and a throwing sender as unknown", async () => {
      await writeFile(transcript, user("u1", "one"));
      const blocked = harness(claude, async () => "blocked");
      blocked.open();
      await vi.waitFor(() => expect(blocked.sent).toHaveLength(1));
      blocked.session.receive(message(1, 1, "hi"));
      await vi.waitFor(() =>
        expect(blocked.sent).toContainEqual({
          id: 1,
          op: "send_failed",
          seq: 1,
          reason: "blocked",
        }),
      );
      blocked.session.close();

      const none = harness(claude);
      none.open();
      await vi.waitFor(() => expect(none.sent).toHaveLength(1));
      none.session.receive(message(1, 1, "hi"));
      await vi.waitFor(() =>
        expect(none.sent).toContainEqual({ id: 1, op: "send_failed", seq: 1, reason: "forbidden" }),
      );
      none.session.close();

      const broken = harness(claude, async () => {
        throw new Error("boom");
      });
      broken.open();
      await vi.waitFor(() => expect(broken.sent).toHaveLength(1));
      broken.session.receive(message(1, 1, "hi"));
      await vi.waitFor(() =>
        expect(broken.sent).toContainEqual({ id: 1, op: "send_failed", seq: 1, reason: "unknown" }),
      );
      broken.session.close();
    });

    it("stops the agent's turn through the stop port, answering by seq, and passes failures through (SIGO-511)", async () => {
      await writeFile(transcript, user("u1", "one"));
      const stop = vi.fn(async () => "stopped" as const);
      const h = harness(claude, undefined, undefined, { stop });
      h.open();
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      h.session.receive(JSON.stringify({ id: 1, op: "stop", seq: 4 }));
      await vi.waitFor(() => expect(h.sent).toContainEqual({ id: 1, op: "stopped", seq: 4 }));
      expect(stop).toHaveBeenCalledWith(REF, expect.any(AbortSignal));
      stop.mockResolvedValueOnce("not_stopped" as never);
      h.session.receive(JSON.stringify({ id: 1, op: "stop", seq: 5 }));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 1, op: "stop_failed", seq: 5, reason: "not_stopped" }),
      );
      stop.mockRejectedValueOnce(new Error("boom"));
      h.session.receive(JSON.stringify({ id: 1, op: "stop", seq: 6 }));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 1, op: "stop_failed", seq: 6, reason: "unknown" }),
      );
      h.session.receive(JSON.stringify({ id: 9, op: "stop", seq: 7 }));
      await vi.waitFor(() =>
        expect(h.sent).toContainEqual({ id: 9, op: "stop_failed", seq: 7, reason: "not_open" }),
      );
      h.session.close();

      const none = harness(claude);
      none.open();
      await vi.waitFor(() => expect(none.sent).toHaveLength(1));
      none.session.receive(JSON.stringify({ id: 1, op: "stop", seq: 1 }));
      await vi.waitFor(() =>
        expect(none.sent).toContainEqual({ id: 1, op: "stop_failed", seq: 1, reason: "forbidden" }),
      );
      none.session.close();
    });

    it("treats a message carrying control characters as a protocol error", () => {
      const h = harness(claude, async () => "sent");
      h.session.receive(message(1, 1, "rm -rf /\u001b[A"));
      expect(h.closed).toEqual(["protocol_error"]);
    });
  });
});
