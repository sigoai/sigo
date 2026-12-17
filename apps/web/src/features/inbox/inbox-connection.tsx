import { useConnectionNotice } from "@sigo/environment/headless";

import type { InboxState } from "./inbox-api.ts";

/**
 * Connection line above the Inbox. A short interruption, such as a planned Host daemon restart, stays silent for
 * the same grace period as the main area's notice (ADR-0083).
 */
export function InboxConnection({ connection }: Pick<InboxState, "connection">) {
  const notice = useConnectionNotice(connection === "recovering");
  const updateRequired = connection === "update-required";
  if (!updateRequired && (!notice || notice === "grace")) return null;
  return (
    <p role="status" data-slot="inbox-connection" className="m-0 px-2 text-body-sm text-fg-subtle">
      {updateRequired ? "Update this computer" : "Reconnecting..."}
    </p>
  );
}
