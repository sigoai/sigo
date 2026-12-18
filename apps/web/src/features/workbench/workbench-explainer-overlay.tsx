import { useLayoutEffect, useRef, useState } from "react";

import { cn } from "../../ui/index.ts";
import { ExplainerDeleteDialog } from "../explainers/explainer-deletion.tsx";
import { useExplainerDeletion } from "../explainers/explainer-lifecycle.ts";
import { ExplainerReader } from "../explainers/explainer-reader.tsx";
import { useOwnerExplainers } from "../explainers/owner-explainers.tsx";
import { FILE_PEEK_DEFAULT_WIDTH, FILE_PEEK_MIN_REMAINING_GRID } from "../files/file-peek-state.ts";
import { usePeekShell } from "./peek/use-peek-shell.ts";
import { consumeFocusKey } from "./shortcuts.ts";

const keepOpenSelectors = [
  "[data-slot=explainer-ready-card]",
  "[data-slot=popover-content]",
  "[role=dialog]",
  "[role=alertdialog]",
  "[role=menu]",
];

export function WorkbenchExplainerOverlay({
  id,
  pinnedSide,
  sidebarCollapsed,
  railOpen,
  onClose,
  onPin,
}: {
  id: string;
  pinnedSide: "left" | "right" | undefined;
  sidebarCollapsed: boolean;
  railOpen: boolean;
  onClose: (restoreFocus: boolean) => void;
  onPin: () => void;
}) {
  const owner = useOwnerExplainers();
  if (!owner?.access.enabled) return null;
  return (
    <ExplainerOverlay
      id={id}
      owner={owner}
      pinnedSide={pinnedSide}
      sidebarCollapsed={sidebarCollapsed}
      railOpen={railOpen}
      onClose={onClose}
      onPin={onPin}
    />
  );
}

function ExplainerOverlay({
  id,
  owner: { access, replica },
  pinnedSide,
  sidebarCollapsed,
  railOpen,
  onClose,
  onPin,
}: Parameters<typeof WorkbenchExplainerOverlay>[0] & {
  owner: NonNullable<ReturnType<typeof useOwnerExplainers>>;
}) {
  const pinned = pinnedSide !== undefined;
  const previouslyPinned = useRef(pinned);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { remove, recover } = useExplainerDeletion(access);
  const summary = replica?.rows.find((row) => row.id === id);
  const { sheetRef, geometry } = usePeekShell({
    sidebarCollapsed,
    railOpen,
    placement: pinned
      ? { kind: "fill" }
      : {
          kind: "anchored",
          preferredWidth: FILE_PEEK_DEFAULT_WIDTH + 8,
          minVisibleGridWidth: FILE_PEEK_MIN_REMAINING_GRID,
          minHeight: 0,
          outset: -8,
        },
    keepOpenSelectors,
    dismissEnabled: !pinned && !confirmDelete,
    onDismiss: onClose,
  });
  useLayoutEffect(() => {
    if (!pinned || !previouslyPinned.current) sheetRef.current?.focus({ preventScroll: true });
    previouslyPinned.current = pinned;
  }, [sheetRef, pinned]);

  return (
    <section
      ref={sheetRef}
      data-slot={pinned ? "explainer-pane" : "explainer-peek"}
      role={pinned ? "region" : "dialog"}
      aria-label={pinned ? "Explainer pane" : "Explainer Peek"}
      tabIndex={-1}
      className={cn(
        "fixed z-30 flex min-h-0 flex-col overflow-hidden bg-surface-card text-fg outline-none",
        pinned
          ? "rounded-card shadow-rest ring-1 ring-line-hair"
          : "rounded-panel shadow-overlay ring-1 ring-line-overlay",
      )}
      style={{
        ...geometry,
        ...(pinned && {
          left: geometry.left + (pinnedSide === "right" ? geometry.width / 2 : 0),
          width: geometry.width / 2,
        }),
      }}
      onKeyDown={(event) => {
        const target = event.target;
        if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
        if (event.key === "Escape" && consumeFocusKey(event.nativeEvent)) onClose(true);
        if (
          !pinned &&
          target === event.currentTarget &&
          event.key === "Enter" &&
          consumeFocusKey(event.nativeEvent)
        )
          onPin();
      }}
    >
      <ExplainerReader
        id={id}
        summary={summary}
        replica={replica}
        access={access}
        onDelete={() => setConfirmDelete(true)}
        onRestore={(item) => {
          if (item.deletedAt != null) recover.mutate({ id: item.id, deletedAt: item.deletedAt });
        }}
        restoring={recover.isPending}
        inset={{ close: () => onClose(true), pin: pinned ? undefined : onPin }}
      />
      <ExplainerDeleteDialog
        target={confirmDelete ? summary : undefined}
        pending={remove.isPending}
        onClose={() => setConfirmDelete(false)}
        onDelete={() => remove.mutate(id, { onSuccess: () => onClose(true) })}
      />
    </section>
  );
}
