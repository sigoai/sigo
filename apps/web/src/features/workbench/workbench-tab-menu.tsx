import { MoveHorizontal, Pencil, X } from "lucide-react";
import type { ReactNode } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../../ui/index.ts";

// Context menu for one Tab: rename, move, and close (keep running).

export function TabMenu({
  disabled,
  moveDisabled,
  onRename,
  onStartMove,
  onClose,
  children,
}: {
  disabled: boolean;
  moveDisabled: boolean;
  onRename: () => void;
  onStartMove: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={disabled} onSelect={onRename}>
          <Pencil aria-hidden="true" />
          Rename tab
        </ContextMenuItem>
        <ContextMenuItem disabled={moveDisabled} onSelect={onStartMove}>
          <MoveHorizontal aria-hidden="true" />
          Move tab
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" disabled={disabled} onSelect={onClose}>
          <X aria-hidden="true" />
          Close tab (keep running)
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
