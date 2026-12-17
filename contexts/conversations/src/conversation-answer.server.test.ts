import { describe, expect, it, vi } from "vitest";

import {
  conversationEntrySchema,
  decodeConversationsRequest,
  decodeConversationsResponse,
  type ConversationEntry,
} from "./contract.ts";
import {
  createJsonConversationsClient as createConversationsClient,
  type JsonChannelEvents,
} from "./conversations-json-client.ts";
import {
  answerQuestion,
  openQuestion,
  type AskedQuestion,
} from "./server/conversation-channel-answer.ts";
import type { ConversationChannelSessionOptions } from "./server/conversation-channel-session-types.ts";

// Answering a question the agent asked without stopping for it (Codex 0.177's request_user_input_async, decision 0131).

const REF = { environmentId: "env", coreId: "core", terminalId: "t1" };
const ASKED_AT = "2026-12-14T12:21:11.956Z";
const asked: ConversationEntry = {
  id: "call_q1",
  kind: "assistant",
  text: "Which color?\n- Red\n- Green",
  ask: {
    question: "Which color?",
    options: [
      { label: "Red", keys: ["shift+left", "1"] },
      { label: "Green", keys: ["shift+left", "2"] },
    ],
  },
  at: ASKED_AT,
};

describe("answer contract", () => {
  it("keeps the keys an adapter chose on an option, and older entries without them", () => {
    expect(conversationEntrySchema.parse(asked)).toEqual(asked);
    const plain = { ...asked, ask: { question: "Which?", options: [{ label: "A" }] } };
    expect(conversationEntrySchema.parse(plain)).toEqual(plain);
  });

  it("takes only short sequences of allowlisted named keys", () => {
    const request = (keys: unknown) =>
      decodeConversationsRequest(
        JSON.stringify({ id: 1, op: "answer", seq: 2, entry: "call_q1", keys }),
      );
    expect(request(["shift+left", "2"])).toEqual({
      id: 1,
      op: "answer",
      seq: 2,
      entry: "call_q1",
      keys: ["shift+left", "2"],
    });
    expect(request(["esc"])).toMatchObject({ keys: ["esc"] });
    // No other key names, no bytes, nothing empty, nothing long.
    expect(request(["ctrl+c"])).toBeUndefined();
    expect(request(["\u001b[1;2D"])).toBeUndefined();
    expect(request(["2\r"])).toBeUndefined();
    expect(request([])).toBeUndefined();
    expect(request(["1", "1", "1", "1", "1"])).toBeUndefined();
    expect(
      decodeConversationsResponse(
        JSON.stringify({ id: 1, op: "answer_failed", seq: 2, reason: "stale" }),
      ),
    ).toEqual({ id: 1, op: "answer_failed", seq: 2, reason: "stale" });
    expect(decodeConversationsResponse(JSON.stringify({ id: 1, op: "answered", seq: 2 }))).toEqual({
      id: 1,
      op: "answered",
      seq: 2,
    });
  });
});

describe("the open question Host daemon checks an answer against", () => {
  it("is the newest asking message until the user writes or the conversation moves on", () => {
    const open = openQuestion(undefined, [{ id: "u1", kind: "user", text: "go" }, asked]);
    expect(open).toEqual({ entry: "call_q1", at: Date.parse(ASKED_AT) });
    const working = {
      id: "t1",
      kind: "tool_call",
      toolUseId: "x",
      tool: "command",
      name: "exec",
      text: "ls",
    } as const;
    expect(openQuestion(open, [working])).toEqual(open);
    expect(openQuestion(open, [{ id: "u2", kind: "user", text: "Green" }])).toBeUndefined();
    expect(openQuestion(open, [{ id: "n1", kind: "new_conversation", text: "" }])).toBeUndefined();
  });

  const OPEN = openQuestion(undefined, [asked]);
  function answering(state: string | undefined, open: AskedQuestion | undefined) {
    const answer = vi.fn<NonNullable<ConversationChannelSessionOptions["answer"]>>(
      async (_reference, _keys, _since, isOpen) => ((await isOpen()) ? "sent" : "stale"),
    );
    const options = {
      claudeHome: "/nowhere",
      transport: { send: () => undefined, close: () => undefined },
      resolveTerminal: async () => ({ app: "codex", pid: 1, state }),
      answer,
    } satisfies ConversationChannelSessionOptions;
    const signal = new AbortController().signal;
    const request = { id: 1, seq: 2, entry: "call_q1", keys: ["shift+left", "2"] as const };
    return {
      answer,
      run: (deps: Partial<Parameters<typeof answerQuestion>[1]> = {}) =>
        answerQuestion(
          { ...request, keys: [...request.keys] },
          { reference: REF, asked: () => open, options, signal, ...deps },
        ),
    };
  }

  it("presses the keys while the question is open and the agent still works on it", async () => {
    const { answer, run } = answering("working", OPEN);
    await expect(run()).resolves.toEqual({ id: 1, op: "answered", seq: 2 });
    // Asked at the message's time, so anyone who typed through Sigo since makes it stale.
    expect(answer).toHaveBeenCalledWith(
      REF,
      ["shift+left", "2"],
      Date.parse(ASKED_AT),
      expect.any(Function),
      expect.any(AbortSignal),
    );
  });

  it("refuses once the turn ended, the question was answered, or Chat cannot type", async () => {
    // Codex drops the question when its turn ends: done, idle, or waiting on something else.
    await expect(answering("done", OPEN).run()).resolves.toMatchObject({ reason: "stale" });
    await expect(answering("blocked", OPEN).run()).resolves.toMatchObject({ reason: "stale" });
    const closed = answering(
      "working",
      openQuestion(OPEN, [{ id: "u2", kind: "user", text: "Red" }]),
    );
    await expect(closed.run()).resolves.toMatchObject({ op: "answer_failed", reason: "stale" });
    expect(closed.answer).not.toHaveBeenCalled();
    const later = answering("working", { entry: "call_q2", at: 0 });
    await expect(later.run()).resolves.toMatchObject({ reason: "stale" });
    await expect(answering("working", OPEN).run({ reference: undefined })).resolves.toMatchObject({
      reason: "not_open",
    });
    const options = {
      claudeHome: "/nowhere",
      transport: { send: () => undefined, close: () => undefined },
      resolveTerminal: async () => undefined,
    };
    await expect(answering("working", OPEN).run({ options })).resolves.toMatchObject({
      reason: "forbidden",
    });
  });
});

describe("conversations client answer", () => {
  it("sends allowlisted keys to an open conversation and settles with Host daemon's reply", async () => {
    const sent: unknown[] = [];
    const replies = ["answered", "answer_failed"];
    let events: JsonChannelEvents | undefined;
    const client = createConversationsClient({
      connect: (next) => {
        events = next;
        queueMicrotask(() => next.open());
        return {
          send: (bytes) => {
            const frame = decodeConversationsRequest(bytes);
            sent.push(frame);
            if (frame?.op === "open")
              next.message(
                JSON.stringify({ id: frame.id, op: "opened", conversationId: "c1", entries: [] }),
              );
            else if (frame?.op === "answer") {
              const op = replies.shift();
              if (op)
                next.message(JSON.stringify({ id: frame.id, op, seq: frame.seq, reason: "stale" }));
            }
          },
          close: () => undefined,
        };
      },
    });
    await expect(client.answer(REF, "call_q1", ["shift+left", "2"])).resolves.toBe("not_open");
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    await expect(client.answer(REF, "call_q1", ["shift+left", "2"])).resolves.toBe("sent");
    expect(sent.at(-1)).toMatchObject({
      op: "answer",
      entry: "call_q1",
      keys: ["shift+left", "2"],
    });
    await expect(client.answer(REF, "call_q1", ["shift+left", "1"])).resolves.toBe("stale");
    // A key this client does not know is never sent: it would end the channel.
    const before = sent.length;
    await expect(client.answer(REF, "call_q1", ["shift+right", "1"])).resolves.toBe("unavailable");
    expect(sent).toHaveLength(before);
    // In flight when the channel drops: unknown, never resent.
    const inFlight = client.answer(REF, "call_q1", ["shift+left", "1"]);
    expect(events).toBeDefined();
    client.dispose();
    await expect(inFlight).resolves.toBe("unknown");
    stop();
  });
});
