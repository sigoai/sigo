import { useIsMutating } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";

import { Dialog, DialogContent, DialogTitle } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { useAccountWorkspaceInbox, WorkspaceInboxNeedsYouRows } from "./workspace-inbox-items.tsx";

/**
 * One invitation, request to join or ownership transfer over the native window of Desktop. The
 * native Workspaces list and `Next that needs you` open it, because a native row cannot answer it.
 */
export function WorkspaceRequestDialog({
  requestId,
  active,
  onClose,
}: {
  readonly requestId: string;
  /** Its tab is in front. */
  readonly active: boolean;
  readonly onClose: () => void;
}) {
  const { api, items, mentions } = useAccountWorkspaceInbox();
  const now = useNow();
  const item = items.find(({ id }) => id === requestId);
  // An answer takes the item away at once, and joining still has a page to open after that.
  const answering = useIsMutating() > 0;
  // Answered, here or on another device.
  const gone = mentions !== undefined && !item && !answering;
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (gone) close();
  }, [gone]);

  return (
    <Dialog
      open={active}
      closeOnRouteChange={false}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-slot="workspace-request-dialog"
        aria-describedby={undefined}
        className="gap-3 bg-surface-popover p-4"
      >
        <DialogTitle className="text-body-lg font-semibold text-fg">Needs you</DialogTitle>
        {mentions === undefined && <p className="text-body text-fg-muted">Loading…</p>}
        {api && <WorkspaceInboxNeedsYouRows api={api} items={item ? [item] : []} now={now} />}
      </DialogContent>
    </Dialog>
  );
}
