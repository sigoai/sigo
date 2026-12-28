import { useEffect } from "react";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useAccountWorkspaceInbox } from "./workspace-inbox-items.tsx";

/**
 * Tells native whether somebody who mentioned the person waits, for the red dot on Workspaces. It needs the
 * account, so it stands below the account service of the page.
 */
export function WaitingMentionsReport({ desktopHost }: { readonly desktopHost: DesktopHost }) {
  const { mentions } = useAccountWorkspaceInbox();
  const waits = mentions && mentions.length > 0;
  useEffect(() => {
    if (waits !== undefined) desktopHost.reportWaitingMentions(waits);
  }, [desktopHost, waits]);
  return null;
}
