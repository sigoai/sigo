import { useState } from "react";

import type { BotReference } from "./bot-document-drafts.ts";
import { firstBotHomeView, type BotHomeView } from "./bot-home-view.ts";
import { setBotHomeOpen, useBotHomeOpen } from "./bot-panel-store.ts";

/**
 * Whether Bot home is open, and what it shows for the Bot in front. Another Bot starts again on its
 * first tab. Once shown, Bot home stays mounted while it is closed, with everything in its place.
 */
export function useBotHome(
  { environmentId, botId }: BotReference,
  /** Undefined until the Bot is loaded. */
  taskCount: number | undefined,
) {
  const open = useBotHomeOpen();
  const subject = `${environmentId}:${botId}`;
  const [shown, setShown] = useState<{ readonly subject: string; readonly view: BotHomeView }>();
  const current = shown?.subject === subject ? shown.view : undefined;
  if (open && !current && taskCount !== undefined) {
    setShown({ subject, view: firstBotHomeView(taskCount) });
  }
  return {
    open,
    setOpen: setBotHomeOpen,
    mounted: current !== undefined,
    view: current ?? firstBotHomeView(taskCount ?? 0),
    setView: (view: BotHomeView) => setShown({ subject, view }),
    /** Opens Bot home on this view. */
    show(view: BotHomeView) {
      setShown({ subject, view });
      setBotHomeOpen(true);
    },
  };
}
