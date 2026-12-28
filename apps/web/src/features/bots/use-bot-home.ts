import { useEffect, useEffectEvent, useState } from "react";

import type { BotConnectorsRequest, BotHomeRequest, BotHomeView } from "./bot-home-view.ts";
import { setBotHomeOpen, useBotHomeOpen } from "./bot-panel-store.ts";

/**
 * Whether something stands beside the conversation, and what it is for the Bot of this page. Once shown, it stays
 * mounted while it is closed, with everything in its place.
 */
export function useBotHome(
  /** False until the Bot is loaded. */
  ready: boolean,
  request?: BotHomeRequest,
) {
  const open = useBotHomeOpen();
  const [shown, setView] = useState<BotHomeView>();
  if (open && ready && !shown) setView({ page: "tasks" });
  /** Opens this page beside the conversation. */
  function show(view: BotHomeView) {
    setView(view);
    setBotHomeOpen(true);
  }
  const connectors = ready ? request?.connectors : undefined;
  const outside = ready ? request?.outside : undefined;
  const [taken, setTaken] = useState<{
    readonly connectors?: BotConnectorsRequest | undefined;
    readonly outside?: string | undefined;
  }>({});
  if (connectors !== taken.connectors || outside !== taken.outside) {
    setTaken({ connectors, outside });
    if (outside) setView({ page: "outside", id: outside });
    else if (connectors) setView({ page: "connectors", request: connectors });
  }
  const take = useEffectEvent(() => {
    setBotHomeOpen(true);
    request?.onTaken();
  });
  // The address is outside of React, and it changes under a page that stays.
  useEffect(() => {
    if (connectors || outside) take();
  }, [connectors, outside]);
  const view: BotHomeView = shown ?? { page: "tasks" };
  return {
    open,
    setOpen: setBotHomeOpen,
    mounted: shown !== undefined,
    view,
    setView: (next: BotHomeView) => setView(next),
    show,
  };
}
