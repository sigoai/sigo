import type { BotSummary } from "@sigo/bots/contract";
import { useStore } from "@sigo/state/react";

import { botPreferencesStore } from "../storage/preferences-storage.ts";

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

export function botPrefKey(environmentId: string, botId: string): string {
  return `${environmentId}:${botId}`;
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
      subtitle = "Paused · cloud time used up today";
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

  return models.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pendingCount > 0 !== b.pendingCount > 0) return a.pendingCount > 0 ? -1 : 1;
    return b.entry.bot.lastActivityAt - a.entry.bot.lastActivityAt;
  });
}

export async function toggleBotPreference(
  kind: "muted" | "pinned",
  environmentId: string,
  botId: string,
): Promise<BotListPreferences> {
  const key = botPrefKey(environmentId, botId);
  const next = toggleBotPrefKey(botPreferencesStore.getState(), kind, key);
  botPreferencesStore.setState(next);
  return botPreferencesStore.getState();
}

export function useBotPreferences(): {
  readonly prefs: BotListPreferences;
  readonly toggleMute: (environmentId: string, botId: string) => void;
  readonly togglePin: (environmentId: string, botId: string) => void;
} {
  const prefs = useStore(botPreferencesStore, (value) => value);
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
