import {
  Copy,
  Maximize2,
  Minimize2,
  Move,
  SquareSplitHorizontal,
  SquareSplitVertical,
  X,
} from "lucide-react";

import {
  ContextMenuItem,
  ContextMenuSeparator,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";

export function FilePaneHeaderIcon() {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinejoin="round"
      aria-hidden="true"
      className="file-pane-icon"
    >
      <path d="M4 2.5h5l3 3V13a.5.5 0 01-.5.5h-7A.5.5 0 014 13z" />
      <path d="M9 2.5v3h3" />
    </svg>
  );
}

export function PaneActionsDotsIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.1" />
      <circle cx="8" cy="8" r="1.1" />
      <circle cx="12.5" cy="8" r="1.1" />
    </svg>
  );
}

export function isPaneMenuTrigger(target: EventTarget): boolean {
  return target instanceof Element && target.closest("[data-pane-menu]") !== null;
}

export function keepFocusElsewhere(event: Event): void {
  const active = document.activeElement;
  if (active && active !== document.body) event.preventDefault();
}

export function diffStatsAriaLabel(added: number, removed: number): string {
  const addedLabel = added === 1 ? "1 line added" : `${added} lines added`;
  return `${addedLabel}, ${removed} removed`;
}

export interface FilePaneMenuProps {
  readonly expanded: boolean;
  readonly zoomDisabled: boolean;
  readonly closeDisabled: boolean;
  readonly resize?: { readonly disabled: boolean; readonly onStart: () => void } | undefined;
  readonly onToggleExpand: () => void;
  readonly onSplit?: ((direction: "right" | "down") => void) | undefined;
  readonly onCopyPath?: (() => void) | undefined;
  readonly onCopyRelativePath?: (() => void) | undefined;
  readonly onClose: () => void;
}

export const DROPDOWN_PARTS = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
};

export const CONTEXT_PARTS = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
};

export function FilePaneMenuItems({
  parts,
  expanded,
  zoomDisabled,
  closeDisabled,
  resize,
  onToggleExpand,
  onSplit,
  onCopyPath,
  onCopyRelativePath,
  onClose,
}: FilePaneMenuProps & { readonly parts: typeof DROPDOWN_PARTS | typeof CONTEXT_PARTS }) {
  const { Item, Separator } = parts;
  return (
    <>
      {onSplit && (
        <>
          <Item disabled={closeDisabled} onSelect={() => onSplit("right")}>
            <SquareSplitHorizontal aria-hidden="true" />
            Split right
          </Item>
          <Item disabled={closeDisabled} onSelect={() => onSplit("down")}>
            <SquareSplitVertical aria-hidden="true" />
            Split down
          </Item>
          <Separator />
        </>
      )}
      <Item disabled={zoomDisabled} onSelect={onToggleExpand}>
        {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        {expanded ? "Restore split" : "Zoom pane"}
      </Item>
      {resize && (
        <Item disabled={resize.disabled} onSelect={resize.onStart}>
          <Move aria-hidden="true" />
          Resize pane
        </Item>
      )}
      {(onCopyPath || onCopyRelativePath) && (
        <>
          <Separator />
          {onCopyPath && (
            <Item onSelect={() => onCopyPath()}>
              <Copy aria-hidden="true" />
              Copy path
            </Item>
          )}
          {onCopyRelativePath && (
            <Item onSelect={() => onCopyRelativePath()}>
              <Copy aria-hidden="true" />
              Copy relative path
            </Item>
          )}
        </>
      )}
      <Separator />
      <Item disabled={closeDisabled} onSelect={onClose}>
        <X aria-hidden="true" />
        Close pane
      </Item>
    </>
  );
}

export interface UnknownPaneCardProps {
  readonly title?: string | null | undefined;
  readonly focused: boolean;
  readonly expanded: boolean;
  readonly zoomDisabled: boolean;
  readonly closeDisabled: boolean;
  readonly resize?: { readonly disabled: boolean; readonly onStart: () => void } | undefined;
  readonly onFocus: () => void;
  readonly onToggleExpand: () => void;
  readonly onClose?: (() => void) | undefined;
}

/** Non-destructive placeholder card for unknown/unsupported layout block content kinds (ADR-0039, SIGO-432). */
export function UnknownPaneCard({
  title,
  focused,
  expanded,
  zoomDisabled,
  closeDisabled,
  resize,
  onFocus,
  onToggleExpand,
  onClose,
}: UnknownPaneCardProps) {
  const heading = title?.trim() || "Unsupported pane";
  return (
    <section
      aria-label={heading}
      data-slot="unknown-pane-card"
      data-focused={focused}
      className="layout-pane file-pane-card"
      onFocusCapture={(event) => {
        if (!isPaneMenuTrigger(event.target)) onFocus();
      }}
      onPointerDownCapture={onFocus}
    >
      <header data-slot="file-pane-head" className="file-pane-head">
        <FilePaneHeaderIcon />
        <h2 className="file-pane-name">{heading}</h2>
        <span className="file-pane-meta" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Pane actions"
              data-pane-menu=""
              className="file-pane-actions-btn"
            >
              <PaneActionsDotsIcon />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={keepFocusElsewhere}>
            <DropdownMenuItem disabled={zoomDisabled} onSelect={onToggleExpand}>
              {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
              {expanded ? "Restore split" : "Zoom pane"}
            </DropdownMenuItem>
            {resize && (
              <DropdownMenuItem disabled={resize.disabled} onSelect={resize.onStart}>
                <Move aria-hidden="true" />
                Resize pane
              </DropdownMenuItem>
            )}
            {onClose && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={closeDisabled} onSelect={onClose}>
                  <X aria-hidden="true" />
                  Close pane
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <div className="file-pane-body">
        <div role="status" className="file-pane-placeholder">
          <span className="file-pane-placeholder-title">Unsupported pane</span>
          <span className="file-pane-placeholder-detail">
            This version of Sigo cannot display this pane. Its layout position is preserved.
          </span>
        </div>
      </div>
    </section>
  );
}
