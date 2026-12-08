import type { BotSummary } from "@sigo/bots/contract";
import { getItemAsync, setItemAsync } from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { z } from "zod";

// Local harmless mobile Bot list preferences (Mute & Pin per Decision 0014 / 0053).
// Stored in SecureStore under `sigo.bots-prefs` (see docs/agents/storage-dictionary.md).

export const BOT_PREFS_STORAGE_KEY = "sigo.bots-prefs";

const botPrefsSchema = z.object({
  muted: z.array(z.string()).default([]),
  pinned: z.array(z.string()).default([]),
});

export interface BotListPreferences {
  readonly muted: readonly string[];
  readonly pinned: readonly string[];
}

export interface AccountBotEntry {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly online: boolean;
  readonly queuedEvents?: number | undefined;
  readonly quotaExhausted?: boolean | undefined;
  readonly bot: BotSummary;
}

export interface MobileBotRowModel {
  readonly key: string;
  readonly entry: AccountBotEntry;
  readonly muted: boolean;
  readonly pinned: boolean;
  readonly desaturated: boolean;
  readonly subtitle: string;
  readonly pendingCount: number;
}

const EMPTY_PREFS: BotListPreferences = { muted: [], pinned: [] };

export function botPrefKey(environmentId: string, botId: string): string {
  return `${environmentId}:${botId}`;
}

export function parseBotPreferences(raw: string | null): BotListPreferences {
  if (!raw) return EMPTY_PREFS;
  try {
    const parsed = botPrefsSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return EMPTY_PREFS;
    return {
      muted: [...new Set(parsed.data.muted)],
      pinned: [...new Set(parsed.data.pinned)],
    };
  } catch {
    return EMPTY_PREFS;
  }
}

export function toggleBotPrefKey(
  prefs: BotListPreferences,
  kind: "muted" | "pinned",
  key: string,
): BotListPreferences {
  const existing = prefs[kind];
  const next = existing.includes(key)
    ? existing.filter((item) => item !== key)
    : [...existing, key];
  return { ...prefs, [kind]: next };
}

/**
 * Formats and sorts mobile Bots rows (IOSBotsList / Android Material 3):
 * pinned Bots appear first, followed by most recently active Bots.
 * Offline local Bots, manually paused Bots, and quota-exhausted Bots render desaturated.
 */
export function buildMobileBotRows(
  entries: readonly AccountBotEntry[],
  prefs: BotListPreferences,
): readonly MobileBotRowModel[] {
  const mutedSet = new Set(prefs.muted);
  const pinnedSet = new Set(prefs.pinned);
  const models: MobileBotRowModel[] = entries.map((entry) => {
    const key = botPrefKey(entry.environmentId, entry.bot.id);
    const muted = mutedSet.has(key);
    const pinned = pinnedSet.has(key);
    const localOffline = entry.bot.runtime === "local" && !entry.online;
    const paused = entry.bot.status === "paused";
    const quotaExhausted = entry.quotaExhausted === true;
    const desaturated = localOffline || paused || quotaExhausted;

    let subtitle: string;
    if (quotaExhausted) {
      subtitle = "Paused · cloud time used up";
    } else if (localOffline) {
      const queued = entry.queuedEvents ?? 0;
      subtitle =
        queued > 0
          ? `${entry.environmentName} offline · ${queued} queued`
          : `${entry.environmentName} offline`;
    } else if (paused) {
      subtitle = "Paused";
    } else {
      subtitle = entry.bot.lastMessagePreview?.trim() || entry.bot.responsibility || "Ready";
    }

    return {
      key,
      entry,
      muted,
      pinned,
      desaturated,
      subtitle,
      pendingCount: muted ? 0 : entry.bot.needsYouCount,
    };
  });

  return models.toSorted((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pendingCount > 0 !== b.pendingCount > 0) return a.pendingCount > 0 ? -1 : 1;
    return b.entry.bot.lastActivityAt - a.entry.bot.lastActivityAt;
  });
}

let currentPrefs: BotListPreferences = EMPTY_PREFS;
let loadingPrefs: Promise<BotListPreferences> | undefined;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export async function loadBotPreferences(): Promise<BotListPreferences> {
  loadingPrefs ??= getItemAsync(BOT_PREFS_STORAGE_KEY)
    .then((stored) => {
      currentPrefs = parseBotPreferences(stored);
      notify();
      return currentPrefs;
    })
    .catch(() => currentPrefs);
  await loadingPrefs;
  return currentPrefs;
}

export async function toggleBotPreference(
  kind: "muted" | "pinned",
  environmentId: string,
  botId: string,
): Promise<BotListPreferences> {
  await loadBotPreferences();
  const previous = currentPrefs;
  const key = botPrefKey(environmentId, botId);
  currentPrefs = toggleBotPrefKey(previous, kind, key);
  notify();
  try {
    await setItemAsync(BOT_PREFS_STORAGE_KEY, JSON.stringify(currentPrefs));
    return currentPrefs;
  } catch (error) {
    currentPrefs = previous;
    notify();
    throw error;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void loadBotPreferences();
  return () => {
    listeners.delete(listener);
  };
}

export function useBotPreferences(): {
  readonly prefs: BotListPreferences;
  readonly toggleMute: (environmentId: string, botId: string) => void;
  readonly togglePin: (environmentId: string, botId: string) => void;
} {
  const prefs = useSyncExternalStore(subscribe, () => currentPrefs);
  return {
    prefs,
    toggleMute: (environmentId, botId) => {
      void toggleBotPreference("muted", environmentId, botId).catch(() => undefined);
    },
    togglePin: (environmentId, botId) => {
      void toggleBotPreference("pinned", environmentId, botId).catch(() => undefined);
    },
  };
}
