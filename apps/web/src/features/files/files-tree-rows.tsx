import type { FilesTreeModel, FilesTreeRow } from "@sigo/files/client";
import { useMemo, type DragEvent, type MouseEvent } from "react";

import type { FilesTreeContextMenuRequest } from "./files-tree-row.tsx";
import { FilesTreeRowItem } from "./files-tree-row.tsx";

export { FilesTreeRowItem } from "./files-tree-row.tsx";

export function FilesTreeRows({
  model,
  rowKeys,
  items,
  fallbackTabbableKey,
  offline,
  onActivateFile,
  onOpenAsPane,
  onHoverFile,
  onContextMenuEntry,
  onDragStartFile,
  onDragEndFile,
}: {
  readonly model: FilesTreeModel;
  readonly onActivateFile?: ((path: string) => void) | undefined;
  readonly onOpenAsPane?: ((path: string) => void) | undefined;
  readonly onHoverFile?: ((path: string | null) => void) | undefined;
  readonly onContextMenuEntry?: ((request: FilesTreeContextMenuRequest) => void) | undefined;
  readonly onDragStartFile?:
    | ((
        entry: Extract<FilesTreeRow, { kind: "entry" }>["entry"],
        event: DragEvent<HTMLDivElement>,
      ) => void)
    | undefined;
  readonly onDragEndFile?: (() => void) | undefined;
  readonly rowKeys: readonly string[];
  readonly items: readonly { readonly index: number; readonly start: number }[];
  readonly fallbackTabbableKey: string | undefined;
  readonly offline: boolean;
}) {
  // Stable action props keep mounted row subscriptions idle when the tree controls change.
  const actions = useMemo(
    () => ({
      onClickEntry(row: Extract<FilesTreeRow, { kind: "entry" }>): void {
        model.focus(row.entry.path);
        if (row.entry.kind === "dir") {
          model.toggleExpanded(row.entry.path);
          return;
        }
        if (!offline) model.select(row.entry.path);
        onActivateFile?.(row.entry.path);
      },
      onDoubleClickEntry(row: Extract<FilesTreeRow, { kind: "entry" }>): void {
        if (row.entry.kind === "dir" || offline || !onOpenAsPane) return;
        model.focus(row.entry.path);
        model.select(row.entry.path);
        onOpenAsPane(row.entry.path);
      },
      onFocusEntry(path: string): void {
        model.focus(path);
      },
      onHoverEntry(path: string | null): void {
        onHoverFile?.(path);
      },
      onContextMenuEntry: onContextMenuEntry
        ? (entry: FilesTreeContextMenuRequest["entry"], event: MouseEvent<HTMLDivElement>) => {
            model.focus(entry.path);
            if (entry.kind !== "dir" && !offline) model.select(entry.path);
            onContextMenuEntry({ entry, x: event.clientX, y: event.clientY });
          }
        : undefined,
    }),
    [model, offline, onActivateFile, onOpenAsPane, onHoverFile, onContextMenuEntry],
  );

  return items.map((item) => {
    const rowKey = rowKeys[item.index];
    if (!rowKey) return null;
    return (
      <FilesTreeRowItem
        key={rowKey}
        model={model}
        rowKey={rowKey}
        fallbackTabbable={rowKey === fallbackTabbableKey}
        top={item.start}
        offline={offline}
        {...actions}
        onDragStartEntry={onDragStartFile}
        onDragEndEntry={onDragEndFile}
      />
    );
  });
}
