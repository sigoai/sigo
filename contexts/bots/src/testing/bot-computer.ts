/**
 * The computer of a Bot for tests of whole pages: it keeps conversations, answers the calls that the pages make, and
 * tells its streams of each change, all through the real client of the Bots protocol.
 */
import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";

import {
  createOutgoingMessages,
  type BotSnapshotReaderPort,
  type OutgoingMessages,
} from "../client.ts";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotConversationItem,
  type BotConversationSummary,
  type BotDecisionCardView,
  type BotMessageWait,
  type BotSummary,
  type WaitReason,
} from "../contract.ts";

export function sideConversation(
  id: string,
  more: Partial<BotConversationSummary> = {},
): BotConversationSummary {
  return {
    id,
    scope: "side",
    title: `Topic ${id}`,
    titleSource: "first_words",
    lastMessagePreview: "Done.",
    lastMessageSeq: 2,
    readSeq: 2,
    unread: false,
    lastActivityAt: 1000,
    archivedAt: null,
    ...more,
  };
}

export interface TestBotComputer {
  readonly target: {
    readonly environmentKey: string;
    readonly environmentId: string;
    readonly rpc: DaemonRpcClient;
    readonly snapshots: BotSnapshotReaderPort;
    readonly outgoing: (botId: string) => OutgoingMessages;
  };
  readonly calls: readonly FakeRpcCall[];
  /** Calls that fail with this error until it is taken away. */
  readonly failing: Map<string, Error>;
  /** Calls that the computer carries out while their answer does not arrive. */
  readonly losing: Set<"SendBotMessage">;
  /** What was asked of one method, newest last. */
  readonly asked: (method: string) => readonly FakeRpcCall["input"][];
  readonly says: (id: string, words: string, turnId?: string) => BotConversationItem;
  readonly wrote: (
    id: string,
    words: string,
    turnId?: string,
    operationId?: string,
  ) => BotConversationItem;
  /** No model can answer in this conversation until it is called with nothing. `asks`: what waits is old. */
  readonly holdBack: (id: string, reason?: WaitReason, asks?: boolean) => void;
  readonly update: (id: string, change: Partial<BotConversationSummary>) => BotConversationSummary;
  readonly titles: () => readonly string[];
  /** Holds the answers to every call, or to one method, until the returned function is called. */
  readonly hold: (method?: string) => () => void;
  /** Another device deletes a conversation. `unseen`: while no client is connected. */
  readonly remove: (id: string, how?: "told" | "unseen") => void;
  /** Ends every stream, so that each client connects again and gets a new snapshot. */
  readonly disconnect: () => void;
}

export function createBotComputer(
  bot: BotSummary,
  sides: readonly BotConversationSummary[] = [],
  cards: readonly BotDecisionCardView[] = [],
): TestBotComputer {
  let clock = 5000;
  let revision = 1;
  let decisionCards = [...cards];
  const mainId = bot.ownerConversationId;
  const listed = new Map<string, BotConversationSummary>(sides.map((side) => [side.id, side]));
  const items = new Map<string, BotConversationItem[]>();
  const calls: FakeRpcCall[] = [];
  const streams = new Set<(event: object) => void>();
  const failing = new Map<string, Error>();
  const losing = new Set<"SendBotMessage">();
  const held = new Map<string, Promise<void>>();
  /** What keeps the model of a conversation from answering, and the messages that wait for it. */
  const back = new Map<string, { reason: WaitReason; asks: boolean; ids: readonly string[] }>();
  let connection = new AbortController();

  function tell(event: { readonly kind: string; readonly [field: string]: unknown }) {
    revision += 1;
    for (const push of streams) push({ ...event, revision, botId: bot.id });
  }
  const main = (): BotConversationSummary => ({
    ...sideConversation(mainId),
    scope: "main",
    title: "",
    titleSource: null,
    lastMessagePreview: bot.lastMessagePreview,
    lastMessageSeq: bot.lastMessageSeq,
    readSeq: bot.readSeq,
  });
  const conversations = () => [
    main(),
    ...[...listed.values()].toSorted(
      (a, b) =>
        Number(a.archivedAt !== null) - Number(b.archivedAt !== null) ||
        b.lastActivityAt - a.lastActivityAt,
    ),
  ];
  function update(id: string, change: Partial<BotConversationSummary>): BotConversationSummary {
    const current = listed.get(id);
    if (!current) throw new Error(`No conversation ${id}.`);
    const next = { ...current, ...change };
    listed.set(id, next);
    tell({ kind: "conversation_updated", conversation: next });
    return next;
  }
  function add(
    id: string,
    words: string,
    from: "owner" | "bot",
    turnId: string,
    operationId?: string,
  ) {
    const kept = items.get(id) ?? [];
    clock += 1;
    const base = {
      id: `${id}-${kept.length + 1}`,
      botId: bot.id,
      conversationId: id,
      seq: kept.length + 1,
      createdAt: clock,
      turnId,
    };
    const item: BotConversationItem =
      from === "owner"
        ? {
            ...base,
            ...(operationId !== undefined && { operationId }),
            kind: "user_message",
            // Its turn is the one that waits for a slot.
            ...(listed.get(id)?.waitingTurn?.turnId === turnId && { waits: true }),
            text: words,
            source: { kind: "trusted_device" },
          }
        : {
            ...base,
            kind: "assistant_message",
            parts: [{ id: "text", kind: "text", text: words }],
          };
    items.set(id, [...kept, item]);
    const read = from === "owner" ? { readSeq: item.seq } : { unread: true };
    if (listed.has(id))
      update(id, {
        lastMessagePreview: words,
        lastMessageSeq: item.seq,
        lastActivityAt: clock,
        archivedAt: null,
        ...read,
      });
    tell({ kind: "conversation_item", conversationId: id, item });
    return item;
  }
  function waits(id: string): readonly BotMessageWait[] {
    const now = back.get(id);
    if (!now?.ids.length) return [];
    const messages = now.ids.map((each) => ({ id: each, canEdit: true, canCancel: true }));
    return [{ turnId: "turn-waits", reason: now.reason, asks: now.asks, since: clock, messages }];
  }
  const tellWaits = (id: string) =>
    tell({ kind: "message_waits_updated", conversationId: id, waits: waits(id) });
  /** An item after the owner changed it, when that is possible. */
  function changedItem(item: BotConversationItem, change: string, text: string) {
    const changedAt = clock;
    if (item.kind === "user_message" && change === "edit")
      return Object.assign({}, item, { text, changedAt });
    if (item.kind === "user_message" && change === "cancel")
      return Object.assign({}, item, { kind: "canceled_message" as const, changedAt });
    if (item.kind === "canceled_message" && change === "undoCancel")
      return Object.assign({}, item, { kind: "user_message" as const, changedAt });
    return item;
  }
  const wireWaits = (id: string) =>
    waits(id).map(({ reason, messages, ...wait }) =>
      Object.assign({}, wait, reason, {
        reason: reason.kind,
        messages: messages.map((message) => ({
          itemId: message.id,
          canEdit: message.canEdit,
          canCancel: message.canCancel,
        })),
      }),
    );
  /** Does what the computer does with messages that wait. */
  function changeWaiting(id: string, ids: readonly string[], change: string, text: string) {
    const now = back.get(id);
    const all = items.get(id) ?? [];
    const undo = change === "undoCancel";
    const known = undo ? all.filter((item) => item.kind === "canceled_message") : all;
    if (
      !now ||
      ids.some((each) => !(undo ? known.some((item) => item.id === each) : now.ids.includes(each)))
    )
      return { applied: false, waits: wireWaits(id) };
    clock += 1;
    const next = all.map((item) =>
      ids.includes(item.id) ? changedItem(item, change, text) : item,
    );
    items.set(id, next);
    const left = now.ids.filter((each) => change !== "cancel" || !ids.includes(each));
    const wanted = change === "stillWanted" || change === "edit";
    back.set(id, {
      ...now,
      ids: undo ? [...left, ...ids] : left,
      asks: now.asks && !wanted,
    });
    const changed = next.filter((item) => ids.includes(item.id));
    for (const item of changed) tell({ kind: "conversation_item", conversationId: id, item });
    tellWaits(id);
    return { applied: true, items: changed.map(wire), waits: wireWaits(id) };
  }
  const wire = (item: BotConversationItem) => ({ ...item, payloadJson: JSON.stringify(item) });
  const reply = { protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION, bot };

  const rpc = createFakeRpcClient(
    async (call) => {
      calls.push(call);
      const { method, input } = call;
      await Promise.all([held.get(""), held.get(method)]);
      const failure = failing.get(method);
      if (failure) throw failure;
      const id = String(input["conversationId"]);
      switch (method) {
        case "ListBots":
          return { environmentId: bot.environmentId, revision, bots: [bot] };
        case "GetBot":
          return { ...reply, decisionCardsJson: decisionCards.map((card) => JSON.stringify(card)) };
        case "GetBotConversation":
          return { items: (items.get(id) ?? []).map(wire), waits: wireWaits(id) };
        case "ChangeWaitingMessages": {
          const change = input["change"] as { case: string; value: { text?: string } };
          return changeWaiting(
            id,
            input["itemIds"] as readonly string[],
            change.case,
            change.value.text ?? "",
          );
        }
        case "SendBotMessage": {
          const text = String(input["text"]);
          const operationId = String(input["operationId"]);
          // Sent again, it is the same message.
          const earlier = (items.get(id) ?? []).find(
            (item) => item.kind === "user_message" && item.operationId === operationId,
          );
          if (earlier?.kind === "user_message")
            return {
              ...reply,
              conversationId: id,
              turnId: earlier.turnId,
              userItem: wire(earlier),
            };
          if (input["opensConversation"]) listed.set(id, sideConversation(id, { title: text }));
          const turnId = `turn-${clock}`;
          const userItem = wire(add(id, text, "owner", turnId, operationId));
          const now = back.get(id);
          if (now) {
            back.set(id, { ...now, ids: [...now.ids, userItem.id] });
            tellWaits(id);
          }
          if (losing.has(method)) throw new Error("The answer was lost.");
          return { ...reply, conversationId: id, turnId, userItem };
        }
        case "MarkBotRead":
          if (listed.has(id)) update(id, { readSeq: Number(input["readSeq"]), unread: false });
          return { bot };
        case "RenameBotConversation":
          return {
            conversation: update(id, { title: String(input["title"]), titleSource: "owner" }),
          };
        case "ArchiveBotConversation":
          return { conversation: update(id, { archivedAt: clock }), bot };
        case "DeleteBotConversation":
          listed.delete(id);
          decisionCards = decisionCards.filter((card) => card.conversationId !== id);
          tell({ kind: "conversation_deleted", conversationId: id, bot });
          return { deleted: true, bot };
        default:
          // Local Tasks, Routines and documents: there are none.
          return {};
      }
    },
    async function* ({ signal }) {
      await held.get("StreamBots");
      const waiting: object[] = [];
      let wake: (() => void) | undefined;
      const push = (event: object) => {
        waiting.push(event);
        wake?.();
      };
      const { signal: connected } = connection;
      const end = () => wake?.();
      connected.addEventListener("abort", end);
      signal?.addEventListener("abort", end);
      push({
        kind: "snapshot",
        protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
        revision,
        environmentId: bot.environmentId,
        bots: [bot],
        conversation: {
          bot,
          outsideConversations: [],
          documents: [],
          decisionCards,
          activeTurns: [],
          conversations: conversations(),
        },
      });
      streams.add(push);
      try {
        for (;;) {
          if (signal?.aborted || connected.aborted) return;
          const event = waiting.shift();
          if (event) yield { ...event, eventJson: JSON.stringify(event) };
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      } finally {
        streams.delete(push);
        signal?.removeEventListener("abort", end);
      }
    },
  );
  const away = () => Promise.reject(new Error("There is no saved snapshot."));
  const outgoing = createOutgoingMessages();
  const target = {
    outgoing: () => outgoing,
    environmentKey: bot.environmentId,
    environmentId: bot.environmentId,
    rpc,
    snapshots: { readPresence: away, readConversation: away, readArchivePage: away },
  };
  return {
    target,
    calls,
    failing,
    losing,
    asked: (method: string) =>
      calls.filter((call) => call.method === method).map(({ input }) => input),
    says: (id: string, words: string, turnId = "turn-0") => add(id, words, "bot", turnId),
    wrote: (id, words, turnId = "turn-0", operationId) =>
      add(id, words, "owner", turnId, operationId),
    holdBack(id, reason, asks = false) {
      if (reason) back.set(id, { reason, asks, ids: back.get(id)?.ids ?? [] });
      else back.delete(id);
      tellWaits(id);
    },
    update,
    titles: () => conversations().map(({ title }) => title),
    hold(method = "") {
      let release = () => {};
      held.set(method, new Promise((resolve) => (release = resolve)));
      return () => {
        held.delete(method);
        release();
      };
    },
    remove(id, how = "told") {
      listed.delete(id);
      decisionCards = decisionCards.filter((card) => card.conversationId !== id);
      if (how === "told") tell({ kind: "conversation_deleted", conversationId: id, bot });
    },
    disconnect() {
      const ended = connection;
      connection = new AbortController();
      ended.abort();
    },
  };
}
