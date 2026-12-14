import { createStore, type StoreApi } from "@sigo/state";

import type { BotConversationItem, BotReplyPart, BotStreamEvent } from "../contract.ts";
import type { BotConversationRead, BotSnapshotReaderPort } from "./bot-snapshots.client.ts";
import {
  applyBotConversationEvent,
  initialBotConversationViewState,
  type BotConversationViewState,
} from "./conversation-reducer.ts";

export interface BotConversationState {
  readonly view: BotConversationViewState;
  readonly online: boolean;
  readonly loadingEarlier: boolean;
  readonly hasEarlierMessages: boolean;
  readonly read: BotConversationRead | undefined;
}

interface ArchivePage {
  readonly contentHash: string;
  readonly items: readonly BotConversationItem[];
}

type TextPart = Extract<BotReplyPart, { kind: "text" }>;
type AssistantMessage = Extract<BotConversationItem, { kind: "assistant_message" }>;

interface ReplyBaseline {
  readonly text: string;
  readonly completed: boolean;
}

interface ConversationProjection {
  readonly live: BotConversationViewState;
  readonly online: boolean;
  readonly pages: ReadonlyMap<string, ArchivePage>;
  readonly loadingPage: object | undefined;
}

interface ConversationUpdates extends ConversationProjection {
  readonly replyBaselines: ReadonlyMap<string, ReplyBaseline>;
  readonly completedReply: AssistantMessage | undefined;
}

function replyBaseline(part: TextPart, completed = false): readonly [string, ReplyBaseline] {
  return [part.id, { text: part.text, completed }];
}

export interface BotConversationStore {
  readonly store: StoreApi<ConversationUpdates>;
  getState(): BotConversationState;
  project(
    updates: ConversationProjection,
    read: BotConversationRead | undefined,
  ): BotConversationState;
  apply(event: BotStreamEvent): void;
  patch(update: (view: BotConversationViewState) => BotConversationViewState): void;
  disconnect(): void;
  resume(): void;
  reset(): void;
  loadEarlier(reader: BotSnapshotReaderPort, environmentId: string): Promise<void>;
}

function project(updates: ConversationProjection, read: BotConversationRead | undefined) {
  const { online, live, pages, loadingPage } = updates;
  const refs = read?.source === "snapshot" ? read.snapshot.archivePages : [];
  const earlier = refs.flatMap(({ pageId, contentHash }) => {
    const page = pages.get(pageId);
    return page?.contentHash === contentHash ? page.items : [];
  });
  const base =
    online || live.deleted || !read ? live : initialBotConversationViewState(read.conversation);
  return {
    view: earlier.length ? { ...base, items: mergeBotItems(earlier, base.items) } : base,
    read,
    online,
    loadingEarlier: loadingPage !== undefined && read?.source === "snapshot",
    hasEarlierMessages: refs.some((ref) => pages.get(ref.pageId)?.contentHash !== ref.contentHash),
  };
}

export function createBotConversationStore(
  botId: string,
  readQuery: () => BotConversationRead | undefined = () => undefined,
): BotConversationStore {
  const store = createStore<ConversationUpdates>(() => ({
    live: initialBotConversationViewState(),
    online: false,
    pages: new Map(),
    loadingPage: undefined,
    replyBaselines: new Map(),
    completedReply: undefined,
  }));

  const announcedReplies = new Set<string>();

  function completedReply(
    state: ConversationUpdates,
    live: BotConversationViewState,
  ): AssistantMessage | undefined {
    const turnId = state.live.activeTurn?.turnId;
    if (!turnId || turnId === live.activeTurn?.turnId) return state.completedReply;
    const reply = live.items.findLast(
      (item): item is AssistantMessage =>
        item.kind === "assistant_message" && item.turnId === turnId,
    );
    if (!reply || announcedReplies.has(reply.id)) return state.completedReply;
    announcedReplies.add(reply.id);
    return reply;
  }

  return {
    store,
    getState: () => project(store.getState(), readQuery()),
    project,
    apply(event) {
      const state = store.getState();
      const live = applyBotConversationEvent(state.live, botId, event);
      if (event.kind === "snapshot" && event.conversation?.bot.id === botId) {
        const cached = readQuery();
        const snapshot = event.conversation;
        const reconciled =
          cached?.source === "live"
            ? {
                ...live,
                bot:
                  cached.conversation.bot.updatedAt > snapshot.bot.updatedAt
                    ? cached.conversation.bot
                    : live.bot,
                items: mergeBotItems(
                  cached.conversation.items.filter(({ seq }) => seq > snapshot.bot.lastMessageSeq),
                  live.items,
                ),
                decisionCards: live.decisionCards.map((card) => {
                  const previous = cached.conversation.decisionCards.find(
                    ({ id }) => id === card.id,
                  );
                  return previous && previous.version > card.version ? previous : card;
                }),
                tasks: live.tasks.map((task) => {
                  const previous = cached.conversation.tasks.find(({ id }) => id === task.id);
                  return previous && previous.updatedAt > task.updatedAt ? previous : task;
                }),
              }
            : live;
        store.setState({
          live: reconciled,
          completedReply: completedReply(state, reconciled),
          online: true,
          pages: new Map(),
          loadingPage: undefined,
          replyBaselines: new Map(
            reconciled.activeTurn?.parts.flatMap((part) =>
              part.kind === "text" ? [replyBaseline(part)] : [],
            ),
          ),
        });
      } else if (live !== state.live) {
        const turnChanged = live.activeTurn?.turnId !== state.live.activeTurn?.turnId;
        const baselinePart =
          event.kind === "part_started" || event.kind === "part_completed"
            ? event.part
            : event.kind === "part_reset"
              ? live.activeTurn?.parts.find(({ id }) => id === event.partId)
              : undefined;
        const replyBaselines = turnChanged
          ? new Map<string, ReplyBaseline>()
          : state.replyBaselines;
        const nextBaselines =
          baselinePart?.kind === "text"
            ? new Map(replyBaselines).set(baselinePart.id, {
                text: baselinePart.text,
                completed: event.kind === "part_completed",
              })
            : replyBaselines;
        store.setState({
          live,
          replyBaselines: nextBaselines,
          completedReply:
            event.kind === "turn_finished" ? completedReply(state, live) : state.completedReply,
        });
      }
    },
    patch(update) {
      const state = store.getState();
      if (state.online && !state.live.deleted) store.setState({ live: update(state.live) });
    },
    resume() {
      const state = store.getState();
      if (state.live.bot && !state.online) store.setState({ online: true });
    },
    disconnect() {
      if (store.getState().online) store.setState({ online: false });
    },
    reset() {
      announcedReplies.clear();
      store.setState(store.getInitialState(), true);
    },
    async loadEarlier(reader, environmentId) {
      const read = readQuery();
      const { loadingPage, pages } = store.getState();
      if (loadingPage || read?.source !== "snapshot") return;
      const { archivePages } = read.snapshot;
      const next = archivePages.reduce<(typeof archivePages)[number] | undefined>(
        (newest, ref) => (pages.get(ref.pageId)?.contentHash !== ref.contentHash ? ref : newest),
        undefined,
      );
      if (!next) return;
      const token = {};
      store.setState({ loadingPage: token });
      try {
        const page = await reader.readArchivePage(botId, next.pageId);
        const current = store.getState();
        const latest = readQuery();
        if (
          current.loadingPage !== token ||
          latest?.source !== "snapshot" ||
          !latest.snapshot.archivePages.some(
            ({ pageId, contentHash }) => pageId === next.pageId && contentHash === next.contentHash,
          ) ||
          page?.pageId !== next.pageId ||
          page.botId !== botId ||
          page.environmentId !== environmentId
        )
          return;
        const active = new Map(
          latest.snapshot.archivePages.map((ref) => [ref.pageId, ref.contentHash]),
        );
        const retained = new Map(
          [...current.pages].filter(([pageId, value]) => active.get(pageId) === value.contentHash),
        );
        retained.set(page.pageId, { contentHash: next.contentHash, items: page.items });
        store.setState({ pages: retained });
      } finally {
        if (store.getState().loadingPage === token) store.setState({ loadingPage: undefined });
      }
    },
  };
}

/** Later collections take precedence for overlapping sequence numbers or item IDs. */
export function mergeBotItems(
  earlier: readonly BotConversationItem[],
  later: readonly BotConversationItem[],
): readonly BotConversationItem[] {
  const sequences = new Set<number>();
  const ids = new Set<string>();
  const merged: BotConversationItem[] = [];
  for (const collection of [later, earlier]) {
    for (const item of collection) {
      if (sequences.has(item.seq) || ids.has(item.id)) continue;
      sequences.add(item.seq);
      ids.add(item.id);
      merged.push(item);
    }
  }
  return merged.sort((left, right) => left.seq - right.seq);
}
