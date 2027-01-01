import { createStore, type StoreApi } from "@sigo/state";

import {
  botReplyText,
  type BotConversationItem,
  type BotReplyPart,
  type BotStreamEvent,
} from "../contract.ts";
import {
  mainConversationSummary,
  type BotConversationSummary,
} from "../contract/conversation-list-schemas.ts";
import type { BotConversationRead, BotSnapshotReaderPort } from "./bot-snapshots.client.ts";
import {
  addBotConversationItems,
  applyBotConversationEvent,
  botConversationContent,
  initialBotConversationsState,
  isNewerItem,
  type BotConversationContent,
  type BotConversationsState,
  type BotConversationViewState,
} from "./conversation-reducer.ts";

/** A Bot and its Main conversation, as its page shows them. */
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

type AssistantMessage = Extract<BotConversationItem, { kind: "assistant_message" }>;

interface ReplyBaseline {
  readonly text: string;
  readonly completed: boolean;
}

/** The baselines of the text parts of one turn, by part ID. Part IDs repeat from turn to turn. */
type TurnBaselines = ReadonlyMap<string, ReplyBaseline>;

interface ConversationProjection {
  readonly live: BotConversationsState;
  readonly online: boolean;
  readonly pages: ReadonlyMap<string, ArchivePage>;
  readonly loadingPage: object | undefined;
}

interface ConversationUpdates extends ConversationProjection {
  /** By turn ID: the text that each reply part had when this client first held it. */
  readonly replyBaselines: ReadonlyMap<string, TurnBaselines>;
  /** By conversation ID: the last reply that this client watched to its end. */
  readonly completedReplies: Readonly<Record<string, AssistantMessage>>;
}

function turnBaselines(parts: readonly BotReplyPart[]): TurnBaselines {
  return new Map(
    parts.flatMap((part): [string, ReplyBaseline][] =>
      part.kind === "text" ? [[part.id, { text: part.text, completed: false }]] : [],
    ),
  );
}

export interface BotConversationStore {
  readonly store: StoreApi<ConversationUpdates>;
  getState(): BotConversationState;
  project(
    updates: ConversationProjection,
    read: BotConversationRead | undefined,
  ): BotConversationState;
  apply(event: BotStreamEvent): void;
  /** Adds the items that a read of one conversation brought. */
  load(conversationId: string, items: readonly BotConversationItem[]): void;
  patch(update: (state: BotConversationsState) => BotConversationsState): void;
  disconnect(): void;
  reset(): void;
  loadEarlier(reader: BotSnapshotReaderPort, environmentId: string): Promise<void>;
}

/**
 * One conversation as a client shows it. A read gives its items up to then, and the stream adds
 * the ones that came since. While the stream is connected, the stream says which turn runs.
 */
export function projectBotConversation(
  streamed: BotConversationContent,
  read: BotConversationContent | undefined,
  /** Whether the stream knows more than the read: it is connected, or it said that the Bot is gone. */
  current: boolean,
): BotConversationContent {
  if (!read) return streamed;
  if (!current) return read;
  return {
    items: streamed.items.length ? mergeBotItems(read.items, streamed.items) : read.items,
    activeTurn: streamed.activeTurn,
    waits: streamed.waits ?? read.waits,
  };
}

/**
 * The list of conversations while the stream is away: what the saved snapshot lists, or, for a
 * read from the computer, what a stream last said, on this page or on another page of the Bot.
 */
function awayConversationList(
  read: BotConversationRead,
  last: readonly BotConversationSummary[],
): readonly BotConversationSummary[] {
  if (read.source !== "snapshot") return read.conversationList ?? last;
  return [
    mainConversationSummary(read.snapshot.bot),
    ...read.snapshot.sideConversations.map(
      ({ items: _items, compactedThroughSeq: _compacted, ...summary }) => summary,
    ),
  ];
}

function project(updates: ConversationProjection, read: BotConversationRead | undefined) {
  const { online, live, pages, loadingPage } = updates;
  const refs = read?.source === "snapshot" ? read.snapshot.archivePages : [];
  const earlier = refs.flatMap(({ pageId, contentHash }) => {
    const page = pages.get(pageId);
    return page?.contentHash === contentHash ? page.items : [];
  });
  const current = online || live.deleted;
  const { conversations: _conversations, ...bot } =
    current || !read
      ? live
      : {
          ...initialBotConversationsState(read.conversation),
          conversationList: awayConversationList(read, live.conversationList),
        };
  const main = projectBotConversation(
    botConversationContent(live, bot.bot?.ownerConversationId),
    read?.main,
    current,
  );
  return {
    view: {
      ...bot,
      items: earlier.length ? mergeBotItems(earlier, main.items) : main.items,
      activeTurn: main.activeTurn,
      waits: main.waits,
    },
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
    live: initialBotConversationsState(),
    online: false,
    pages: new Map(),
    loadingPage: undefined,
    replyBaselines: new Map(),
    completedReplies: {},
  }));

  const announcedReplies = new Set<string>();
  /** Turns that this client watched and that ended before it held their reply, with their conversation. */
  const endedTurns = new Map<string, string>();

  /** Notes the turns that ran in `previous` and no longer do, then gives each reply that is here now. */
  function completedReplies(
    state: ConversationUpdates,
    live: BotConversationsState,
    ended: boolean,
  ): ConversationUpdates["completedReplies"] {
    if (ended) {
      for (const [id, { activeTurn }] of Object.entries(state.live.conversations)) {
        if (activeTurn && botConversationContent(live, id).activeTurn?.turnId !== activeTurn.turnId)
          endedTurns.set(activeTurn.turnId, id);
      }
    }
    const added: Record<string, AssistantMessage> = {};
    for (const [turnId, conversationId] of endedTurns) {
      const reply = botConversationContent(live, conversationId).items.findLast(
        (item): item is AssistantMessage =>
          item.kind === "assistant_message" && item.turnId === turnId,
      );
      if (!reply) continue;
      endedTurns.delete(turnId);
      if (botReplyText(reply.parts) === "") continue;
      if (announcedReplies.has(reply.id)) continue;
      announcedReplies.add(reply.id);
      added[conversationId] = reply;
    }
    return Object.keys(added).length
      ? { ...state.completedReplies, ...added }
      : state.completedReplies;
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
                decisionCards: live.decisionCards.map((card) => {
                  const previous = cached.conversation.decisionCards.find(
                    ({ id }) => id === card.id,
                  );
                  return previous && previous.version > card.version ? previous : card;
                }),
              }
            : live;
        store.setState({
          live: reconciled,
          completedReplies: completedReplies(state, reconciled, true),
          online: true,
          pages: new Map(),
          loadingPage: undefined,
          replyBaselines: new Map(
            snapshot.activeTurns.map((turn) => [turn.turnId, turnBaselines(turn.parts)]),
          ),
        });
      } else if (live !== state.live) {
        let replyBaselines = state.replyBaselines;
        if ("conversationId" in event) {
          const before = botConversationContent(state.live, event.conversationId).activeTurn;
          const turn = botConversationContent(live, event.conversationId).activeTurn;
          if (before && before.turnId !== turn?.turnId && replyBaselines.has(before.turnId)) {
            const kept = new Map(replyBaselines);
            kept.delete(before.turnId);
            replyBaselines = kept;
          }
          const part =
            event.kind === "part_started" || event.kind === "part_completed"
              ? event.part
              : event.kind === "part_reset"
                ? turn?.parts.find(({ id }) => id === event.partId)
                : undefined;
          if (turn && part?.kind === "text") {
            const baseline = { text: part.text, completed: event.kind === "part_completed" };
            replyBaselines = new Map(replyBaselines).set(
              turn.turnId,
              new Map(replyBaselines.get(turn.turnId)).set(part.id, baseline),
            );
          }
        }
        store.setState({
          live,
          replyBaselines,
          completedReplies:
            event.kind === "turn_finished"
              ? completedReplies(state, live, true)
              : state.completedReplies,
        });
      }
    },
    load(conversationId, items) {
      const state = store.getState();
      const live = addBotConversationItems(state.live, conversationId, items);
      if (live === state.live) return;
      store.setState({ live, completedReplies: completedReplies(state, live, false) });
    },
    patch(update) {
      const state = store.getState();
      if (state.online && !state.live.deleted) store.setState({ live: update(state.live) });
    },
    disconnect() {
      if (store.getState().online) store.setState({ online: false });
    },
    reset() {
      announcedReplies.clear();
      endedTurns.clear();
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
          page.items.some(
            (item) =>
              item.botId !== botId ||
              item.conversationId !== latest.snapshot.bot.ownerConversationId,
          ) ||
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

const removedOf = (item: BotConversationItem) =>
  "attachments" in item
    ? (item.attachments ?? []).filter(({ bytes }) => bytes.state === "removed").length
    : 0;

/**
 * Later collections take precedence for overlapping sequence numbers or item IDs, unless the owner
 * changed a message that waited, or the bytes of an Attachment were removed: a client that was away has
 * the item from before, and reads what it is now.
 */
export function mergeBotItems(
  earlier: readonly BotConversationItem[],
  later: readonly BotConversationItem[],
): readonly BotConversationItem[] {
  const sequences = new Set<number>();
  const ids = new Set<string>();
  const merged: BotConversationItem[] = [];
  const known = new Map(earlier.map((item) => [item.id, item]));
  for (const collection of [later, earlier]) {
    for (const item of collection) {
      if (sequences.has(item.seq) || ids.has(item.id)) continue;
      sequences.add(item.seq);
      ids.add(item.id);
      const read = known.get(item.id);
      merged.push(
        read && (isNewerItem(read, item) || removedOf(read) > removedOf(item)) ? read : item,
      );
    }
  }
  return merged.sort((left, right) => left.seq - right.seq);
}
