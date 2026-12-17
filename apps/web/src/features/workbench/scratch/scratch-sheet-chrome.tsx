import { ChevronsDown, ChevronsUp, Terminal, X } from "lucide-react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { Button } from "../../../ui/index.ts";
import { AnimatePresence, useReducedMotion } from "../../../ui/motion/index.ts";
import { isApple, useShortcutHint } from "../shortcuts.ts";
import { clampScratchHeightForGrid } from "./scratch-state.ts";

/** Compute the next clamped Scratch height for keyboard resize shortcuts on the top drag handle. */
export function nextKeyboardResizeHeight(
  key: string,
  shiftKey: boolean,
  currentHeight: number,
  gridHeight: number,
  minHeight: number,
  maxHeight: number,
): number | undefined {
  const step = shiftKey ? 64 : 24;
  if (key === "ArrowUp") return clampScratchHeightForGrid(currentHeight + step, gridHeight);
  if (key === "ArrowDown") return clampScratchHeightForGrid(currentHeight - step, gridHeight);
  if (key === "Home") return minHeight;
  if (key === "End") return maxHeight;
  return undefined;
}

/**
 * Portals Scratch directly into `document.body` so its `z-index: 35` sits above pane grid and Peek (`30`)
 * while staying below global modals/Cmd+K (`--z-modal: 60`), menus (`70`), and tooltips/toasts (`80`).
 * Skips entrance/exit presence animations completely under reduced motion.
 */
export function ScratchSheetPresence({
  visible,
  children,
}: {
  readonly visible: boolean;
  readonly children: ReactNode;
}) {
  const reducedMotion = useReducedMotion() ?? false;
  const content = reducedMotion ? (
    visible ? (
      children
    ) : null
  ) : (
    <AnimatePresence>{visible ? children : null}</AnimatePresence>
  );
  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}

/** Error and skeleton fallback states shown inside the Scratch sheet body while summoning. */
export function ScratchSheetFallback({
  error,
  onRetry,
}: {
  readonly error: string | null;
  readonly onRetry: () => void;
}) {
  if (error) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center"
        role="alert"
      >
        <p className="text-label text-fg-muted">{error}</p>
        <Button type="button" variant="secondary" size="small" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  return (
    <div className="terminal-peek-loading" role="status" aria-label="Opening Scratch terminal">
      {["42%", "60%", "35%", "54%", "30%", "48%"].map((width) => (
        <span key={width} aria-hidden="true" style={{ width }} />
      ))}
    </div>
  );
}

export interface ScratchResizeHandleProps {
  readonly minHeight: number;
  readonly maxHeight: number;
  readonly currentHeight: number;
  readonly dragging: boolean;
  readonly onPointerDown: ((event: ReactPointerEvent<HTMLDivElement>) => void) | undefined;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

/** Top drag bar for resizing the Scratch sheet vertically (Decision 0113, ScratchTerminal board). */
export function ScratchResizeHandle({
  minHeight,
  maxHeight,
  currentHeight,
  dragging,
  onPointerDown,
  onKeyDown,
}: ScratchResizeHandleProps) {
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-label="Resize Scratch"
      aria-valuemin={minHeight}
      aria-valuemax={maxHeight}
      aria-valuenow={Math.round(currentHeight)}
      title="Drag to resize"
      data-slot="scratch-resize-handle"
      data-dragging={dragging || undefined}
      className="scratch-resize-handle"
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <span aria-hidden="true" className="scratch-resize-pill" />
    </div>
  );
}

export interface ScratchSheetHeaderProps {
  readonly titleId: string;
  readonly rootName: string | undefined;
  readonly canPin: boolean;
  readonly zoomed: boolean;
  readonly onPin: () => void;
  readonly onToggleZoom: () => void;
  readonly onHide: () => void;
}

/** Scratch sheet header: `Scratch · <root name>`, Open as pane (`⌘↵`), Zoom, and Hide buttons. */
export function ScratchSheetHeader({
  titleId,
  rootName,
  canPin,
  zoomed,
  onPin,
  onToggleZoom,
  onHide,
}: ScratchSheetHeaderProps) {
  const toggleHint = useShortcutHint("toggle-scratch");
  const zoomHint = useShortcutHint("toggle-pane-zoom");
  const pinKey = isApple ? "⌘↵" : "Ctrl+Enter";
  const pinTitle = `Open as pane ${pinKey}`;
  const zoomLabel = zoomed ? "Restore Scratch" : "Zoom Scratch";
  const effectiveZoomHint = zoomHint || (isApple ? "⇧⌘Enter" : "Ctrl+Shift+Enter");
  const zoomTitle = `${zoomLabel} ${effectiveZoomHint}`;
  const effectiveToggleHint = toggleHint || (isApple ? "⌘J" : "Ctrl+`");
  const hideTitle = `Hide ${effectiveToggleHint}`;

  return (
    <header
      data-slot="scratch-sheet-header"
      className="flex h-10 flex-none items-center gap-2 border-b border-line-hair pr-2 pl-3.5"
    >
      <Terminal className="size-4 flex-none text-fg-muted" aria-hidden="true" />
      <h2 id={titleId} className="m-0 min-w-0 truncate text-body font-semibold">
        Scratch
        {rootName && <span className="font-normal text-fg-muted"> · {rootName}</span>}
      </h2>
      <span className="flex-1" />
      <Button
        type="button"
        variant="secondary"
        size="small"
        className="gap-2 px-3"
        title={pinTitle}
        disabled={!canPin}
        onClick={onPin}
      >
        Open as pane
        <kbd aria-hidden="true" className="font-sans text-caption font-normal text-fg-subtle">
          {pinKey}
        </kbd>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="small"
        iconOnly
        className="text-fg-muted hover:text-fg"
        aria-label={zoomLabel}
        aria-pressed={zoomed}
        title={zoomTitle}
        onClick={onToggleZoom}
      >
        {zoomed ? <ChevronsDown aria-hidden="true" /> : <ChevronsUp aria-hidden="true" />}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="small"
        iconOnly
        className="text-fg-muted hover:text-fg"
        aria-label="Hide Scratch"
        title={hideTitle}
        onClick={onHide}
      >
        <X aria-hidden="true" />
      </Button>
    </header>
  );
}
