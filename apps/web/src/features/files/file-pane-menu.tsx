import {
  Copy,
  Maximize2,
  Minimize2,
  Move,
  SquareSplitHorizontal,
  SquareSplitVertical,
  X,
} from "lucide-react";
import type { PointerEventHandler } from "react";

import {
  ContextMenuItem,
  ContextMenuSeparator,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  PaneCardFrame,
  PaneCardHeader,
} from "../../ui/index.ts";
import { isDraggableHeaderTarget } from "../workbench/use-pane-drag.ts";

export const PANE_ACTIONS_BUTTON_CLASS =
  "grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none data-[state=open]:bg-fill-hover data-[state=open]:text-fg";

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
      className="flex-none text-fg-muted"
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

export function FilePanePlaceholder({
  title,
  detail,
  dataSlot,
}: {
  readonly title: string;
  readonly detail: string;
  readonly dataSlot?: string | undefined;
}) {
  return (
    <div
      role="status"
      data-slot={dataSlot}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6 text-center"
    >
      <span className="text-body font-medium text-fg">{title}</span>
      <span className="max-w-85 text-body-sm text-fg-muted">{detail}</span>
    </div>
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
  readonly solo?: boolean | undefined;
  readonly expanded: boolean;
  readonly zoomDisabled: boolean;
  readonly closeDisabled: boolean;
  readonly draggable?: boolean | undefined;
  readonly dragging?: boolean | undefined;
  readonly onHeaderPointerDown?: PointerEventHandler<HTMLElement> | undefined;
  readonly resize?: { readonly disabled: boolean; readonly onStart: () => void } | undefined;
  readonly onFocus: () => void;
  readonly onToggleExpand: () => void;
  readonly onClose?: (() => void) | undefined;
}

/** Non-destructive placeholder card for unknown/unsupported layout block content kinds (ADR-0039, decision 0138, SIGO-432). */
export function UnknownPaneCard({
  title,
  focused,
  solo = false,
  expanded,
  zoomDisabled,
  closeDisabled,
  draggable = false,
  dragging = false,
  onHeaderPointerDown,
  resize,
  onFocus,
  onToggleExpand,
  onClose,
}: UnknownPaneCardProps) {
  const heading = title?.trim() || "Unsupported pane";
  return (
    <PaneCardFrame
      slot="unknown-pane-card"
      aria-label={heading}
      focused={focused}
      solo={solo}
      dragging={dragging}
      className="layout-pane"
      onFocusCapture={(event) => {
        if (!isPaneMenuTrigger(event.target)) onFocus();
      }}
      onPointerDownCapture={(event) => {
        if (draggable && event.button === 0 && isDraggableHeaderTarget(event.target)) return;
        onFocus();
      }}
    >
      <PaneCardHeader draggable={draggable} onPointerDown={onHeaderPointerDown}>
        <FilePaneHeaderIcon />
        <h2 className="m-0 max-w-3/5 flex-none truncate text-body font-semibold text-fg">
          {heading}
        </h2>
        <span className="min-w-0 flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Pane actions"
              data-pane-menu=""
              className={PANE_ACTIONS_BUTTON_CLASS}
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
      </PaneCardHeader>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <FilePanePlaceholder
          title="Unsupported pane"
          detail="This version of Sigo cannot display this pane. Its layout position is preserved."
        />
      </div>
    </PaneCardFrame>
  );
}
