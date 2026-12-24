import type { ReactNode } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../../ui/index.ts";
import { copyPath } from "./file-body.tsx";
import { useAfterMenu } from "./use-after-menu.ts";
import type { FileActions } from "./use-file-actions.ts";

/** The menu of a row in the rail (DeskFiles board, `files=menu`). */
export function FileRowMenu({
  path,
  actions,
  onPeek,
  pinnable,
  children,
}: {
  readonly path: string;
  readonly actions: FileActions;
  /** Undefined for a folder. */
  readonly onPeek: (() => void) | undefined;
  readonly pinnable: boolean;
  readonly children: ReactNode;
}) {
  const { after, onCloseAutoFocus } = useAfterMenu();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>
        {onPeek && <ContextMenuItem onSelect={after(onPeek)}>Peek</ContextMenuItem>}
        {pinnable && (
          <ContextMenuItem onSelect={after(() => actions.pin(path))}>Open as pane</ContextMenuItem>
        )}
        {onPeek && <ContextMenuSeparator />}
        <ContextMenuItem onSelect={after(() => actions.insert(path))}>Insert path</ContextMenuItem>
        <ContextMenuItem onSelect={() => copyPath(actions.absolute(path))}>
          Copy path
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => copyPath(path)}>Copy relative path</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
