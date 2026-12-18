import { describe, expect, it, vi } from "vitest";

import type { ConversationDisplayCache } from "./client.ts";
import {
  decodeConversationsRequest,
  decodeConversationsResponse,
  type ConversationEntry,
  type ConversationsResponse,
} from "./contract.ts";
import { createJsonConversationsClient as createConversationsClient } from "./conversations-json-client.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";
const REF = { environmentId: "env", coreId: "core", terminalId: "t1" };
const userEntry = (id: string, text: string): ConversationEntry => ({ id, kind: "user", text });

describe("conversations client resume", () => {
  it("resumes with an empty acknowledgment or only missing entries and snapshots after daemon restart", async () => {
    let generation = "00000000-0000-4000-8000-000000000001";
    let entries: ConversationEntry[] = [userEntry("u1", "one")];
    let disconnect: (() => void) | undefined;
    const replies = vi.fn();

    const store = createConversationsClient({
      reconnectBaseDelayMs: 1,
      connect(events) {
        disconnect = () => events.close();
        queueMicrotask(events.open);
        return {
          send(bytes) {
            const req = decodeConversationsRequest(bytes);
            if (req?.op !== "open") return;
            const cursor = { generation, seq: entries.length };
            const from = req.resume?.cursor;
            const sameGen = from?.generation === generation && from.seq <= entries.length;
            const frame: ConversationsResponse = sameGen
              ? {
                  id: req.id,
                  op: "opened",
                  conversationId: SESSION,
                  entries: entries.slice(from.seq),
                  from,
                  cursor,
                }
              : {
                  id: req.id,
                  op: "opened",
                  conversationId: SESSION,
                  entries,
                  cursor,
                };
            replies(frame);
            events.message(JSON.stringify(frame));
          },
          close: () => undefined,
        };
      },
    });

    const stop = store.watch(REF, () => {});
    const opens = () =>
      replies.mock.calls.map(([reply]) => reply).filter((reply) => reply.op === "opened");
    try {
      await expect.poll(opens).toHaveLength(1);
      const initial = opens()[0];
      expect(initial).toMatchObject({ entries: [expect.objectContaining({ id: "u1" })] });

      disconnect?.();
      await expect.poll(opens).toHaveLength(2);
      expect(opens()[1]).toMatchObject({
        from: initial.cursor,
        cursor: initial.cursor,
        entries: [],
      });

      entries = [...entries, userEntry("u2", "two")];
      disconnect?.();
      await expect.poll(opens).toHaveLength(3);
      expect(opens()[2]).toMatchObject({
        from: initial.cursor,
        entries: [expect.objectContaining({ id: "u2" })],
      });
      const applied = store.getState(REF);
      expect(applied.status === "open" && applied.entries.map((entry) => entry.id)).toEqual([
        "u1",
        "u2",
      ]);

      generation = "00000000-0000-4000-8000-000000000002";
      disconnect?.();
      await expect.poll(opens).toHaveLength(4);
      expect(opens()[3]).not.toHaveProperty("from");
      expect(opens()[3]).toMatchObject({
        entries: [expect.objectContaining({ id: "u1" }), expect.objectContaining({ id: "u2" })],
      });
    } finally {
      stop();
      store.dispose();
    }
  });

  it("applies a display cursor across cold observers without using the display base for interactive history", async () => {
    let generation = "00000000-0000-4000-8000-000000000001";
    let messages = [{ id: "u1", kind: "user" as const, text: "one" }];
    let stored: Awaited<ReturnType<ConversationDisplayCache["read"]>>;
    const cache: ConversationDisplayCache = {
      read: async () => stored,
      save(value, cursor) {
        stored = { value, cursor };
      },
    };
    const replies = vi.fn();
    const sent = vi.fn();
    const output = () =>
      replies.mock.calls.map(([reply]) => reply).filter((reply) => reply.op === "display");

    async function visit(mode: "text" | "metadata" = "text") {
      const before = output().length;
      const client = createConversationsClient({
        connect(events) {
          queueMicrotask(events.open);
          return {
            send(bytes) {
              const req = decodeConversationsRequest(bytes);
              if (!req) return;
              if (req.op === "send") sent(req.text);
              if (req.op !== "open") return;
              const cursor = { generation, seq: messages.length };
              const displayReq = req.resume?.display;
              if (displayReq) {
                const from = displayReq.cursor;
                const sameGen = from?.generation === generation && from.seq <= messages.length;
                const slice = sameGen ? messages.slice(from.seq) : messages;
                const displayFrame: ConversationsResponse = {
                  id: req.id,
                  op: "display",
                  value: {
                    conversationId: SESSION,
                    entries: displayReq.mode === "metadata" ? [] : slice,
                    count: displayReq.mode === "metadata" ? messages.length : slice.length,
                  },
                  cursor,
                  ...(sameGen && from && { from }),
                };
                replies(decodeConversationsResponse(JSON.stringify(displayFrame)));
                events.message(JSON.stringify(displayFrame));
              }
              const openedFrame: ConversationsResponse = {
                id: req.id,
                op: "opened",
                conversationId: SESSION,
                entries: messages,
                cursor,
              };
              events.message(JSON.stringify(openedFrame));
            },
            close: () => undefined,
          };
        },
      });
      const release = client.watch(REF, () => {}, { mode, cache });
      try {
        await expect.poll(output).toHaveLength(before + 1);
        await expect.poll(() => client.getState(REF).status).toBe("open");
        return client.getState(REF);
      } finally {
        release();
        client.dispose();
      }
    }

    await visit();
    expect(output()[0]).toMatchObject({
      value: { entries: [{ id: "u1", text: "one" }], count: 1 },
    });
    const originalCursor = stored?.cursor;
    await visit();
    expect(output()[1]).toMatchObject({
      from: originalCursor,
      cursor: originalCursor,
      value: { entries: [], count: 0 },
    });
    messages = [...messages, { id: "u2", kind: "user", text: "two" }];
    const live = await visit();
    expect(output()[2]).toMatchObject({
      from: originalCursor,
      value: { entries: [{ id: "u2" }], count: 1 },
    });
    expect(stored?.value).toMatchObject({ entries: [{ id: "u1" }, { id: "u2" }], count: 2 });
    expect(live.status === "open" && live.entries.map(({ id }) => id)).toEqual(["u1", "u2"]);
    expect(sent).not.toHaveBeenCalled();

    generation = "00000000-0000-4000-8000-000000000002";
    await visit();
    expect(output()[3]).not.toHaveProperty("from");
    expect(output()[3]).toMatchObject({
      value: { entries: [{ id: "u1" }, { id: "u2" }], count: 2 },
    });

    stored = undefined;
    await visit("metadata");
    expect(output()[4]).toMatchObject({ value: { entries: [], count: 2 } });
    expect(JSON.stringify(stored)).not.toContain('"two"');
    expect(decodeConversationsRequest(JSON.stringify(output()[4]))).toBeUndefined();
  });
});
