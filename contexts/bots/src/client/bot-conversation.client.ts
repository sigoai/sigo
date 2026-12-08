import { createStore, type StoreApi } from "@sigo/state";

import type { BotConversationItem, BotStreamEvent } from "../contract.ts";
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

export interface BotConversationStore {
  readonly store: StoreApi<BotConversationState>;
  apply(event: BotStreamEvent): void;
  applyRead(read: BotConversationRead): void;
  patch(update: (view: BotConversationViewState) => BotConversationViewState): void;
  disconnect(): void;
  reset(): void;
  loadEarlier(reader: BotSnapshotReaderPort, environmentId: string): Promise<void>;
}

export function createBotConversationStore(botId: string): BotConversationStore {
  const store = createStore<BotConversationState>(() => ({
    view: initialBotConversationViewState(),
    online: false,
    loadingEarlier: false,
    hasEarlierMessages: false,
    read: undefined,
  }));
  const loaded = new Map<
    string,
    {
      readonly contentHash: string;
      readonly items: readonly BotConversationItem[];
    }
  >();

  return {
    store,
    apply(event) {
      const state = store.getState();
      const view = applyBotConversationEvent(state.view, botId, event);
      if (event.kind === "snapshot" && event.conversation?.bot.id === botId) {
        loaded.clear();
        store.setState({
          view,
          read: { source: "live", conversation: event.conversation },
          online: true,
          hasEarlierMessages: false,
          loadingEarlier: false,
        });
      } else if (view !== state.view) {
        store.setState({ view });
      }
    },
    applyRead(read) {
      const current = store.getState();
      if (current.online || current.read === read) return;
      const refs = read.source === "snapshot" ? read.snapshot.archivePages : [];
      const currentPages = new Map(refs.map((ref) => [ref.pageId, ref.contentHash]));
      for (const [pageId, page] of loaded) {
        if (currentPages.get(pageId) !== page.contentHash) loaded.delete(pageId);
      }
      const view = initialBotConversationViewState(read.conversation);
      store.setState({
        view:
          loaded.size > 0
            ? {
                ...view,
                items: mergeBotItems(
                  [...loaded.values()].flatMap((page) => page.items),
                  view.items,
                ),
              }
            : view,
        read,
        hasEarlierMessages: refs.some((ref) => !loaded.has(ref.pageId)),
        loadingEarlier: false,
      });
    },
    patch(update) {
      const state = store.getState();
      if (state.read?.source !== "snapshot") store.setState({ view: update(state.view) });
    },
    disconnect() {
      if (store.getState().online) store.setState({ online: false });
    },
    reset() {
      loaded.clear();
      store.setState(store.getInitialState(), true);
    },
    async loadEarlier(reader, environmentId) {
      const { read, loadingEarlier } = store.getState();
      if (loadingEarlier || read?.source !== "snapshot") return;
      const next = read.snapshot.archivePages.findLast((page) => !loaded.has(page.pageId));
      if (!next) return;
      store.setState({ loadingEarlier: true });
      try {
        const page = await reader.readArchivePage(botId, next.pageId);
        if (store.getState().read !== read) return;
        if (
          page?.pageId !== next.pageId ||
          page.botId !== botId ||
          page.environmentId !== environmentId
        )
          return;
        loaded.set(page.pageId, { contentHash: next.contentHash, items: page.items });
        const { view } = store.getState();
        store.setState({
          view: { ...view, items: mergeBotItems(page.items, view.items) },
          hasEarlierMessages: read.snapshot.archivePages.some((ref) => !loaded.has(ref.pageId)),
        });
      } finally {
        if (store.getState().read === read) store.setState({ loadingEarlier: false });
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
