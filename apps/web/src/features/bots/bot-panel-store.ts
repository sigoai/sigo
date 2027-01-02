import { createPersistedStore, createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import { BOT_HOME_TABS, type BotHomeTab } from "./bot-home-view.ts";

// Whether Bot home is open, on which tab, and how wide it is, on this device and for all Bots (decision 0203).

/** Between the two cards of the Bot page, and between a card and the edge of the page. */
export const BOT_PAGE_GAP = 4;
export const BOT_HOME_MIN_WIDTH = 272;
export const BOT_HOME_MAX_WIDTH = 472;

/** The stored width counts 8px beside the card, as it did when a rail held both (ADR-0071). It does not follow the gap. */
const STORED_EXTRA = 8;
const DEFAULT_STORED_WIDTH = 332 + STORED_EXTRA;
const MIN_STORED_WIDTH = BOT_HOME_MIN_WIDTH + STORED_EXTRA;
const MAX_STORED_WIDTH = BOT_HOME_MAX_WIDTH + STORED_EXTRA;

const openStore = createPersistedStore({
  key: { name: "sigo:bot-home-rail-open", medium: "localStorage", retention: "device" },
  storage: localPreferenceStorage,
  schema: z.boolean(),
  defaultValue: false,
  decode: (raw: string) => raw === "true",
  encode: String,
  register: true,
});

const tabStore = createPersistedStore<BotHomeTab>({
  key: { name: "sigo:bot-home-tab", medium: "localStorage", retention: "device" },
  storage: localPreferenceStorage,
  schema: z.enum(BOT_HOME_TABS),
  // Who the Bot is comes first (decision 0255).
  defaultValue: "about",
  decode: (raw: string): BotHomeTab => BOT_HOME_TABS.find((tab) => tab === raw) ?? "about",
  encode: String,
  register: true,
});

const widthStore = createPersistedStore({
  key: { name: "sigo:bot-home-rail-width", medium: "localStorage", retention: "device" },
  storage: localPreferenceStorage,
  schema: z.number().int().min(MIN_STORED_WIDTH).max(MAX_STORED_WIDTH),
  defaultValue: DEFAULT_STORED_WIDTH,
  decode: (raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed)
      ? Math.min(MAX_STORED_WIDTH, Math.max(MIN_STORED_WIDTH, parsed))
      : DEFAULT_STORED_WIDTH;
  },
  encode: String,
  register: true,
});

/** What the browser would not store; it lasts as long as the page. */
const unstored = createStore<{
  readonly open?: boolean;
  readonly tab?: BotHomeTab;
  readonly width?: number;
}>(() => ({}), { register: true });

export function useBotHomeOpen(): boolean {
  const stored = useStore(openStore, (open) => open);
  return useStore(unstored, ({ open }) => open) ?? stored;
}

export function setBotHomeOpen(open: boolean): void {
  const { open: _replaced, ...rest } = unstored.getState();
  try {
    openStore.setState(open);
    unstored.setState(rest, true);
  } catch {
    unstored.setState({ ...rest, open }, true);
  }
}

/** The tab that was open last, for any Bot. */
export function useBotHomeTab(): BotHomeTab {
  const stored = useStore(tabStore, (tab) => tab);
  return useStore(unstored, ({ tab }) => tab) ?? stored;
}

export function setBotHomeTab(tab: BotHomeTab): void {
  const { tab: _replaced, ...rest } = unstored.getState();
  try {
    tabStore.setState(tab);
    unstored.setState(rest, true);
  } catch {
    unstored.setState({ ...rest, tab }, true);
  }
}

/** The width of the card, without the gap. */
export function useBotHomeWidth(): number {
  const stored = useStore(widthStore, (width) => width);
  return (useStore(unstored, ({ width }) => width) ?? stored) - STORED_EXTRA;
}

export function setBotHomeWidth(cardWidth: number): void {
  const width = Math.round(cardWidth) + STORED_EXTRA;
  const { width: _replaced, ...rest } = unstored.getState();
  try {
    widthStore.setState(width);
    unstored.setState(rest, true);
  } catch {
    unstored.setState({ ...rest, width }, true);
  }
}
