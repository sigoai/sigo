import { useEffect } from "react";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useAccountWorkspaceInbox } from "./workspace-inbox-items.tsx";

/**
 * Tells native whether somebody waits for the person, for the red dot on Workspaces. It needs the
 * account, so it stands below the account service of the page.
 */
export function WaitingReport({ desktopHost }: { readonly desktopHost: DesktopHost }) {
  const { waiting } = useAccountWorkspaceInbox();
  const waits = waiting && waiting.length > 0;
  useEffect(() => {
    if (waits !== undefined) desktopHost.reportWaitingMentions(waits);
  }, [desktopHost, waits]);
  return null;
}
