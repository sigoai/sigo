import { useState } from "react";

import { firstBotHomeView, type BotHomeView } from "./bot-home-view.ts";
import { setBotHomeOpen, useBotHomeOpen } from "./bot-panel-store.ts";

/**
 * Whether Bot home is open, and what it shows for the Bot of this page. Once shown, it stays mounted
 * while it is closed, with everything in its place.
 */
export function useBotHome(
  /** Undefined until the Bot is loaded. */
  taskCount: number | undefined,
) {
  const open = useBotHomeOpen();
  const [shown, setView] = useState<BotHomeView>();
  if (open && !shown && taskCount !== undefined) setView(firstBotHomeView(taskCount));
  return {
    open,
    setOpen: setBotHomeOpen,
    mounted: shown !== undefined,
    view: shown ?? firstBotHomeView(taskCount ?? 0),
    setView: (view: BotHomeView) => setView(view),
    /** Opens Bot home on this view. */
    show(view: BotHomeView) {
      setView(view);
      setBotHomeOpen(true);
    },
  };
}
