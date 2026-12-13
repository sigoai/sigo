import type { ComponentProps, PointerEvent as ReactPointerEvent, ReactNode } from "react";

import { buildFileActionMenuItems, FilePeekMoreMenu } from "./file-actions-menu.tsx";
import { FileDiffCounts } from "./file-diff-view.tsx";

type FilePeekMenuHandlers = ComponentProps<typeof FilePeekMoreMenu>["handlers"];
type FilePeekMenuItems = ReturnType<typeof buildFileActionMenuItems>;

function FileHeaderIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinejoin="round"
      aria-hidden="true"
      className="file-peek-file-icon"
    >
      <path d="M4 2.5h5l3 3V13a.5.5 0 01-.5.5h-7A.5.5 0 014 13z" />
      <path d="M9 2.5v3h3" />
    </svg>
  );
}

function MoreActionsIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.1" />
      <circle cx="8" cy="8" r="1.1" />
      <circle cx="12.5" cy="8" r="1.1" />
    </svg>
  );
}

function ClosePeekIcon() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function FilePeekHeader({
  name,
  dir,
  isGone,
  canPin,
  diffCounts,
  headerTabs,
  moreMenuItems,
  moreMenuHandlers,
  onMoreMenuOpenChange,
  onOpenAsPane,
  onClose,
  onHeaderDragStart,
  draggingHeader,
}: {
  readonly name: string;
  readonly dir: string;
  readonly isGone: boolean;
  readonly canPin: boolean;
  readonly diffCounts: { readonly added: number; readonly removed: number } | null;
  readonly headerTabs: ReactNode;
  readonly moreMenuItems: FilePeekMenuItems;
  readonly moreMenuHandlers: FilePeekMenuHandlers;
  readonly onMoreMenuOpenChange: ((open: boolean) => void) | undefined;
  readonly onOpenAsPane: (() => void) | undefined;
  readonly onClose: () => void;
  readonly onHeaderDragStart: ((event: ReactPointerEvent<HTMLElement>) => void) | undefined;
  readonly draggingHeader: boolean | undefined;
}) {
  return (
    <header
      data-slot="file-peek-header"
      data-draggable-pin={(canPin && Boolean(onHeaderDragStart)) || undefined}
      data-dragging-pin={draggingHeader || undefined}
      className="file-peek-header"
      onPointerDown={canPin ? onHeaderDragStart : undefined}
    >
      <FileHeaderIcon />
      <div className="file-peek-heading">
        <h2 className="file-peek-name" data-gone={isGone || undefined}>
          {name}
        </h2>
        <span className="file-peek-dir" title={dir}>
          {dir}
        </span>
      </div>

      {diffCounts && <FileDiffCounts added={diffCounts.added} removed={diffCounts.removed} />}

      {headerTabs}

      {canPin && (
        <button
          type="button"
          title="Open as pane ↵"
          className="file-peek-pin-btn"
          onClick={onOpenAsPane}
        >
          Open as pane
          <kbd className="file-peek-kbd-inline">↵</kbd>
        </button>
      )}

      <FilePeekMoreMenu
        name={name}
        items={moreMenuItems}
        onOpenChange={onMoreMenuOpenChange}
        handlers={moreMenuHandlers}
        trigger={
          <button
            type="button"
            aria-label="More actions"
            title="Copy path, Open in editor, Reveal in Finder"
            className="file-peek-icon-btn"
          >
            <MoreActionsIcon />
          </button>
        }
      />

      <button
        type="button"
        aria-label="Close peek"
        title="Close Esc"
        className="file-peek-icon-btn"
        onClick={onClose}
      >
        <ClosePeekIcon />
      </button>
    </header>
  );
}

export function FilePeekFooter({
  canPin,
  footerInfo,
}: {
  readonly canPin: boolean;
  readonly footerInfo: string;
}) {
  return (
    <footer className="file-peek-footer" data-slot="file-peek-footer">
      <span className="file-peek-hint">
        <kbd className="file-peek-hint-kbd">Esc</kbd>
        Close
      </span>
      {canPin && (
        <span className="file-peek-hint">
          <kbd className="file-peek-hint-kbd">↵</kbd>
          Open as pane
        </span>
      )}
      <span className="file-peek-hint">
        <kbd className="file-peek-hint-kbd">↑ ↓</kbd>
        Browse files
      </span>
      <span className="file-peek-footer-spacer" />
      <span className="file-peek-info">{footerInfo}</span>
    </footer>
  );
}
