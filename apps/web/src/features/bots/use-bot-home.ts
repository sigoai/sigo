import { useEffect, useEffectEvent, useState } from "react";

import {
  botHomeTab,
  type BotConnectorsRequest,
  type BotHomeRequest,
  type BotHomeView,
} from "./bot-home-view.ts";
import { setBotHomeOpen, setBotHomeTab, useBotHomeOpen, useBotHomeTab } from "./bot-panel-store.ts";

/**
 * Whether something stands beside the conversation, and what it is for the Bot of this page. Once shown, it stays
 * mounted while it is closed, with everything in its place.
 */
export function useBotHome(
  /** False until the Bot is loaded. */
  ready: boolean,
  request?: BotHomeRequest,
  /** A conversation other than Main stands on the page. */
  aside = false,
) {
  const open = useBotHomeOpen();
  const lastTab = useBotHomeTab();
  /** The page that a press or a request chose. */
  const [shown, setShown] = useState<BotHomeView>();
  const [mounted, setMounted] = useState(false);
  if (open && ready && !mounted) setMounted(true);
  // Until a page is chosen, the list of conversations stands beside one that an address or a link opened, and it
  // stays when the way leads back to Main.
  const [listed, setListed] = useState(false);
  if (aside && !listed) setListed(true);
  function setView(view: BotHomeView) {
    setShown(view);
    setBotHomeTab(botHomeTab(view));
  }
  /** Opens this page beside the conversation. */
  function show(view: BotHomeView) {
    setView(view);
    setBotHomeOpen(true);
  }
  const connectors = ready ? request?.connectors : undefined;
  const outside = ready ? request?.outside : undefined;
  const task = ready ? request?.task : undefined;
  const message = ready ? request?.message : undefined;
  const [taken, setTaken] = useState<{
    readonly connectors?: BotConnectorsRequest | undefined;
    readonly outside?: string | undefined;
    readonly task?: string | undefined;
  }>({});
  if (connectors !== taken.connectors || outside !== taken.outside || task !== taken.task) {
    setTaken({ connectors, outside, task });
    if (task) setShown({ page: "task", taskId: task });
    else if (outside) setShown({ page: "outside", id: outside });
    else if (connectors) setShown({ page: "connectors", request: connectors });
  }
  const take = useEffectEvent(() => {
    if (connectors || outside || task) {
      setBotHomeOpen(true);
      // A connector and an Outside conversation are pages of Settings.
      setBotHomeTab(task ? "tasks" : "settings");
    }
    request?.onTaken();
  });
  // The address is outside of React, and it changes under a page that stays.
  useEffect(() => {
    if (connectors || outside || task || message) take();
  }, [connectors, outside, task, message]);
  const view: BotHomeView = shown ?? { page: listed ? "conversations" : lastTab };
  return {
    open,
    setOpen: setBotHomeOpen,
    mounted,
    view,
    setView,
    show,
  };
}
