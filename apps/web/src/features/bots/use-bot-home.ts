import { useEffect, useEffectEvent, useState } from "react";

import { firstBotHomeView, type BotConnectorsRequest, type BotHomeView } from "./bot-home-view.ts";
import { setBotHomeOpen, useBotHomeOpen } from "./bot-panel-store.ts";

/**
 * Whether Bot home is open, and what it shows for the Bot of this page. Once shown, it stays mounted
 * while it is closed, with everything in its place.
 */
export function useBotHome(
  /** Undefined until the Bot is loaded. */
  taskCount: number | undefined,
  /** What the link to this page asked for, until it was done once. */
  request?: {
    readonly connectors: BotConnectorsRequest | undefined;
    readonly onTaken: () => void;
  },
) {
  const open = useBotHomeOpen();
  const [shown, setView] = useState<BotHomeView>();
  if (open && !shown && taskCount !== undefined) setView(firstBotHomeView(taskCount));
  /** Opens Bot home on this view. */
  function show(view: BotHomeView) {
    setView(view);
    setBotHomeOpen(true);
  }
  const connectors = taskCount === undefined ? undefined : request?.connectors;
  const take = useEffectEvent((asked: BotConnectorsRequest) => {
    show({ tab: "settings", connectors: asked });
    request?.onTaken();
  });
  // The address is outside of React, and it changes under a page that stays.
  useEffect(() => {
    if (connectors) take(connectors);
  }, [connectors]);
  return {
    open,
    setOpen: setBotHomeOpen,
    mounted: shown !== undefined,
    view: shown ?? firstBotHomeView(taskCount ?? 0),
    setView: (view: BotHomeView) => setView(view),
    show,
  };
}
