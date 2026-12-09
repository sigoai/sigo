import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decodeConversationsResponse, type ConversationsResponse } from "./contract.ts";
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

function harness(facts: ConversationTerminalFacts | undefined) {
  const sent: ConversationsResponse[] = [];
  const closed: string[] = [];
  const session = createConversationChannelSession({
    claudeHome: home,
    latestCount: 2,
    notStartedPollMs: 20,
    resolveTerminal: async () => facts,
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

  it("answers unavailable with a reason instead of guessing", async () => {
    await writeFile(join(home, "sessions", "100.json"), "{not json");
    await writeFile(transcript, user("u1", "one"));
    const h = harness(claude);
    h.open();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "invalid_session_file" });
    h.session.close();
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
    const codex = harness({ app: "codex", pid: 6 });
    codex.open();
    await vi.waitFor(() => expect(shell.sent).toHaveLength(1));
    await vi.waitFor(() => expect(codex.sent).toHaveLength(1));
    expect(shell.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "not_agent_terminal" });
    expect(codex.sent[0]).toEqual({ id: 1, op: "unavailable", reason: "unsupported_agent" });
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
});
