import { useEffect } from "react";

import { useAccountWorkspaceInbox } from "../workspaces/workspace-inbox-items.tsx";
import type { DesktopHost } from "./desktop-host.ts";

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
