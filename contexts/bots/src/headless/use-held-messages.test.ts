import { expect, test, vi } from "vitest";

import type { BotConversationItem, WaitingMessages } from "../contract.ts";
import { heldMessages, joinWaiting } from "./use-held-messages.ts";

const said = (seq: number, operationId?: string): BotConversationItem => ({
  kind: "user_message",
  id: `item_${seq}`,
  botId: "iris",
  conversationId: "iris",
  seq,
  turnId: "turn_1",
  ...(operationId && { operationId }),
  text: `Message ${seq}`,
  source: { kind: "trusted_device" },
  createdAt: seq,
});

test("the messages that wait on the computer keep the order of the conversation and the key of their row", () => {
  const limit = { kind: "limit", codingPlan: "codex" } as const;
  const wait = { turnId: "turn_1", reason: limit, since: 1_000 };
  const held = heldMessages(
    {
      items: [said(1, "op_1"), said(2), said(3)],
      activeTurn: null,
      waits: [
        {
          ...wait,
          asks: true,
          messages: [
            { id: "item_2", canEdit: true, canCancel: true },
            { id: "item_1", canEdit: false, canCancel: true },
          ],
        },
      ],
    },
    [],
    undefined,
    5_000,
  );
  expect(held).toEqual([
    { id: "op_1", text: "Message 1", for: limit, asks: { waited: 4_000 }, begun: true },
    { id: "item_2", text: "Message 2", for: limit, asks: { waited: 4_000 } },
  ]);
  expect(heldMessages(undefined, [], undefined, 5_000)).toEqual([]);
});

test("a message that comes next can change only while no model has it", () => {
  const next = (seq: number, more: object): BotConversationItem =>
    Object.assign(said(seq), { waits: true, ...more });
  const items = [
    next(1, {}),
    next(2, { joining: true }),
    next(3, { source: { kind: "chat_account", app: "telegram", name: "Ada" } }),
    next(4, { waits: undefined, steered: true }),
  ];
  const held = heldMessages({ items, activeTurn: null }, [], undefined, 5_000);
  expect(held).toEqual([
    { id: "item_1", text: "Message 1", for: { kind: "answer", newest: true } },
  ]);
});

test("a message whose conversation has no slot says what holds them, as long as the computer does", () => {
  const items = [1, 2].map((seq) =>
    Object.assign(said(seq), { waits: true, turnId: `turn_${seq}` }),
  );
  const busy = { busyOwnerConversations: 2, busyOutsideConversations: 1 };
  const reasons = (turnWait?: { readonly turnId: string } & typeof busy) =>
    heldMessages({ items, activeTurn: null }, [], turnWait).map((message) => message.for);
  const next = { kind: "answer", newest: true };
  expect(reasons({ turnId: "turn_2", ...busy })).toEqual([next, { kind: "turn", ...busy }]);
  // While its words are changed it waits for that, and can still be changed.
  expect(reasons()).toEqual([next, next]);
});

function place(ids: readonly string[], inTime = true) {
  const answers = () => vi.fn(async () => inTime);
  return {
    list: ids.map((id) => ({ id, text: id, for: { kind: "computer" } as const })),
    hold: answers(),
    release: vi.fn(),
    change: answers(),
    cancel: answers(),
    restore: answers(),
    settle: vi.fn(),
    confirm: answers(),
  } satisfies WaitingMessages;
}

test("each message is changed where it is kept, and one that came too late is told", async () => {
  const computer = place(["a", "b"]);
  const device = place(["c"]);
  const all = joinWaiting({ ...computer, canceled: new Set(["gone"]) }, device);
  expect(all.list.map(({ id }) => id)).toEqual(["a", "b", "c"]);

  await all.hold("c");
  await all.restore("gone");
  expect(device.hold).toHaveBeenCalledWith("c");
  expect(computer.restore).toHaveBeenCalledWith("gone");
  expect(await all.cancel(["a", "b", "c"])).toBe(true);
  expect(computer.cancel).toHaveBeenCalledWith(["a", "b"]);
  expect(device.cancel).toHaveBeenCalledWith(["c"]);
  await all.confirm(["b"]);
  expect(computer.confirm).toHaveBeenCalledWith(["b"]);
  expect(device.confirm).not.toHaveBeenCalled();

  expect(await joinWaiting(place(["a"], false), device).cancel(["a", "c"])).toBe(false);
});
