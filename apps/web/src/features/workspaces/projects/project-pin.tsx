import {
  projectPinsCollectionDescriptor,
  setProjectPinned,
  WorkspaceSyncMutationRejectedError,
} from "@sigo/workspaces/client";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";
import { useRef, useState } from "react";
import { Pin } from "lucide-react";

import { Button, cn, ContextMenuItem, DropdownMenuItem } from "../../../ui/index.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";

export function usePinnedProjectIds() {
  const { session } = useWorkspaceTasksSession();
  const { items } = useWorkspaceSyncCollection(session, projectPinsCollectionDescriptor);
  return new Set(items.map(({ projectId }) => projectId));
}

export function useProjectPin(projectId: string, pinned: boolean) {
  const { session, canMutate, showInfoToast } = useWorkspaceTasksSession();
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  function toggle() {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    let queued = false;
    void setProjectPinned(session, projectId, !pinned, () => {
      queued = true;
      submitting.current = false;
      setPending(false);
    }).catch((error: unknown) => {
      if (!queued) {
        submitting.current = false;
        setPending(false);
      }
      if (!(error instanceof WorkspaceSyncMutationRejectedError)) {
        showInfoToast("Could not change this pin. Try again.");
      }
    });
  }
  if (!canMutate) return;
  return {
    pinned,
    label: pinned ? "Unpin" : "Pin to sidebar",
    toggle,
    pending,
  };
}

type PinAction = NonNullable<ReturnType<typeof useProjectPin>>;

export function ProjectPinButton({ pin, row = false }: { pin: PinAction; row?: boolean }) {
  return (
    <Button
      type="button"
      size="small"
      iconOnly
      variant="ghost"
      aria-label={pin.label}
      aria-pressed={pin.pinned}
      title={pin.label}
      disabled={pin.pending}
      onClick={pin.toggle}
      className={cn(
        "size-7 rounded-capsule",
        pin.pinned ? "text-fg" : "text-fg-muted",
        row &&
          !pin.pinned &&
          "opacity-0 group-focus-within/project:opacity-100 group-hover/project:opacity-100 group-data-[state=open]/project:opacity-100 pointer-coarse:opacity-100",
      )}
    >
      <Pin aria-hidden="true" className={cn("size-3.5", pin.pinned && "fill-current")} />
    </Button>
  );
}

export function ProjectPinMenuItem({
  pin,
  contextMenu = false,
}: {
  pin: PinAction;
  contextMenu?: boolean;
}) {
  const Item = contextMenu ? ContextMenuItem : DropdownMenuItem;
  return (
    <Item disabled={pin.pending} onSelect={pin.toggle}>
      <Pin aria-hidden="true" className={pin.pinned ? "fill-current" : undefined} />
      {pin.label}
    </Item>
  );
}
