import type { PaletteItem, PaletteItemStatus } from "@sigo/commands";

import type { BotSummary } from "./schemas.ts";

// Bot Palette items (ADR-0065): pure projection of cached Bot catalogs.

/** Primary Command of a Bot Palette item: open the Bot conversation page. */
export const OPEN_BOT_COMMAND = "open-bot";

function botStatus(bot: BotSummary): PaletteItemStatus | undefined {
  if (bot.needsYouCount > 0) return "Needs you";
  if (bot.inProgressCount > 0) return "In progress";
  return undefined;
}

/** Bot items for one computer's cached catalog. */
export function botPaletteItems(snapshot: {
  readonly computer: string;
  /** Catalog is the last snapshot of an offline computer: rows say `Offline`. */
  readonly offline: boolean;
  readonly bots: readonly BotSummary[];
}): PaletteItem[] {
  const { computer, offline } = snapshot;
  return snapshot.bots.map((bot) => {
    const status = botStatus(bot);
    return {
      ref: { kind: "bot", environmentId: bot.environmentId, botId: bot.id },
      title: bot.name,
      subtitle: [computer, offline ? "Offline" : bot.lastMessagePreview]
        .filter((part): part is string => Boolean(part))
        .join(" · "),
      ...((status || offline) && {
        accessories: { ...(status && { agentState: status }), ...(offline && { offline: true }) },
      }),
      searchTerms: [computer, bot.responsibility].filter((part): part is string => Boolean(part)),
      primaryCommand: OPEN_BOT_COMMAND,
      enterable: false,
    };
  });
}
