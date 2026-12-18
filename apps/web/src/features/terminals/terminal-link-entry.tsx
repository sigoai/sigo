import { getRouteApi } from "@tanstack/react-router";
import { useEffectEvent, useLayoutEffect } from "react";

import { useOpenWorkbenchTerminal } from "../inbox/use-inbox-navigation.ts";
import { TERMINAL_ROUTE } from "./terminal-links.ts";

const route = getRouteApi(TERMINAL_ROUTE);

/** Open each legacy route entry once, after the destination has authorized its terminal. */
export function TerminalLinkEntry() {
  const { environmentId, coreId, terminalId } = route.useParams();
  const open = useOpenWorkbenchTerminal();
  const openEntry = useEffectEvent((environmentId: string, coreId: string, address: string) => {
    void open({ environmentId, coreId, terminalId: address }, undefined, { legacy: true });
  });
  useLayoutEffect(() => {
    openEntry(environmentId, coreId, terminalId);
  }, [environmentId, coreId, terminalId]);
  return null;
}
