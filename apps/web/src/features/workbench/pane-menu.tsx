import { SHORTCUT_ACTIONS } from "@sigo/keymap";
import {
  Ellipsis,
  Maximize2,
  Minimize2,
  Move,
  SquareSplitHorizontal,
  SquareSplitVertical,
  Type,
  X,
} from "lucide-react";
import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  usePortalContainer,
} from "../../ui/index.ts";
import { TERMINAL_FONT_SIZE } from "../settings/appearance.ts";
import { useShortcutConfiguration } from "./shortcuts.ts";
import type { PaneFontSize } from "./use-pane-font-size.ts";

// Pane menu (roadmap cleanup: zoom, font size, and close moved from inline text buttons into the menu).
// The same menu items serve both the title-bar `...` dropdown and the pane context menu.
// SIGO-461: While closed, neither `PaneMenuButton` nor `PaneContextMenu` mounts a Radix `Menu` root (avoiding 188 idle
// capture-phase `document` keydown listeners and menu item trees across 94 panes), while keeping the exact 24x24 `...`
// button box and `data-chrome-paint` ellipsis SVG in the DOM for 100% frame-0 single-canvas header parity.

const PANE_FONT_SIZES = Array.from(
  { length: TERMINAL_FONT_SIZE.max - TERMINAL_FONT_SIZE.min + 1 },
  (_, index) => TERMINAL_FONT_SIZE.min + index,
);

const TOUCH_LONG_PRESS_MS = 700;

function clearAllTouchTimers(timers: Set<ReturnType<typeof setTimeout>>): void {
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
}

const TRIGGER_CLASS =
  "grid size-6 flex-none place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle hover:bg-fill-hover data-[state=open]:bg-fill-hover";

export interface PaneMenuProps {
  expanded: boolean;
  zoomDisabled: boolean;
  onToggleExpand: () => void;
  /** Split this pane horizontally or vertically (moved from top bar into the pane menu per decision 0055). */
  split?: { disabled: boolean; onSplit: (direction: "right" | "down") => void };
  resize?: { disabled: boolean; onStart: () => void };
  /** Font size is adjustable only when the pane contains a terminal. */
  font?: PaneFontSize;
  /** Closable panes (terminal blocks) include "Close pane": removes from layout while keeping the terminal running (SIGO-197). */
  close?: { disabled: boolean; onClose: () => void };
  /** "End terminal": removes from layout and terminates the process (Herdr App's pane.close semantics). */
  end?: { disabled: boolean; onEnd: () => void };
  /** Main view switcher (ADR-0028): `Terminal | Chat` moved from the title bar into the menu to keep the title bar single-line like Herdr App. */
  view?: PaneMenuView;
}

export interface PaneMenuView {
  current: "terminal" | "chat";
  /** When no chat history exists, "Chat" is disabled with the reason shown beside the option (ADR-0012: disable with reason, do not hide). */
  chatAvailable: boolean;
  reason: string;
  onView: (view: "terminal" | "chat") => void;
}

function PaneMenuItems({
  expanded,
  zoomDisabled,
  onToggleExpand,
  split,
  resize,
  font,
  close,
  end,
  view,
}: PaneMenuProps) {
  const { labels } = useShortcutConfiguration();
  const closeHint = labels("close-pane")[0];
  const zoomHint = labels("toggle-pane-zoom")[0];
  const splitRightHint = labels("split-right")[0];
  const splitDownHint = labels("split-down")[0];
  const increaseHint = labels("font-increase").join(" / ");
  const decreaseHint = labels("font-decrease").join(" / ");
  const resetHint = labels("font-reset").join(" / ");
  return (
    <>
      {view && (
        <>
          <DropdownMenuRadioGroup
            aria-label="View"
            value={view.current}
            onValueChange={(value) => view.onView(value === "chat" ? "chat" : "terminal")}
          >
            <DropdownMenuRadioItem value="terminal">Terminal</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="chat" disabled={!view.chatAvailable}>
              Chat
              {!view.chatAvailable && <span className="text-fg-subtle"> ({view.reason})</span>}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
        </>
      )}
      {split && (
        <>
          <DropdownMenuItem disabled={split.disabled} onSelect={() => split.onSplit("right")}>
            <SquareSplitHorizontal aria-hidden="true" />
            Split right
            {splitRightHint && (
              <DropdownMenuShortcut aria-hidden="true">{splitRightHint}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={split.disabled} onSelect={() => split.onSplit("down")}>
            <SquareSplitVertical aria-hidden="true" />
            Split down
            {splitDownHint && (
              <DropdownMenuShortcut aria-hidden="true">{splitDownHint}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem disabled={zoomDisabled} onSelect={onToggleExpand}>
        {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        {expanded ? "Restore split" : "Zoom pane"}
        {zoomHint && <DropdownMenuShortcut aria-hidden="true">{zoomHint}</DropdownMenuShortcut>}
      </DropdownMenuItem>
      {resize && (
        <DropdownMenuItem disabled={resize.disabled} onSelect={resize.onStart}>
          <Move aria-hidden="true" />
          Resize pane
        </DropdownMenuItem>
      )}
      {font && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Type aria-hidden="true" />
            Font size
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              aria-label="Terminal font size"
              value={String(font.size ?? font.defaultSize)}
            >
              {PANE_FONT_SIZES.map((size) => (
                <DropdownMenuRadioItem
                  key={size}
                  value={String(size)}
                  onSelect={() => font.change(size)}
                >
                  {size} px
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={font.size === undefined}
              onSelect={() => font.change(undefined)}
            >
              Follow appearance ({font.defaultSize} px)
              {resetHint && (
                <DropdownMenuShortcut aria-hidden="true">{resetHint}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!font.canIncrease} onSelect={font.increase}>
              {SHORTCUT_ACTIONS["font-increase"][0]}
              {increaseHint && (
                <DropdownMenuShortcut aria-hidden="true">{increaseHint}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!font.canDecrease} onSelect={font.decrease}>
              {SHORTCUT_ACTIONS["font-decrease"][0]}
              {decreaseHint && (
                <DropdownMenuShortcut aria-hidden="true">{decreaseHint}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      {close && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={close.disabled} onSelect={close.onClose}>
            <X aria-hidden="true" />
            Close pane <span className="text-fg-subtle">(keep running)</span>
            {closeHint && <DropdownMenuShortcut>{closeHint}</DropdownMenuShortcut>}
          </DropdownMenuItem>
          {end && (
            <DropdownMenuItem variant="destructive" disabled={end.disabled} onSelect={end.onEnd}>
              <X aria-hidden="true" />
              End terminal
            </DropdownMenuItem>
          )}
        </>
      )}
    </>
  );
}

function focusFirstMenuItem(content: HTMLElement): void {
  const first = content.querySelector<HTMLElement>('[role^="menuitem"]:not([data-disabled])');
  if (first) first.focus({ preventScroll: true });
  else content.focus({ preventScroll: true });
}

/**
 * When the menu closes, return focus to `target` only if focus dropped back to `document.body`.
 * If the user already clicked elsewhere (such as another pane's terminal) during close, leave focus there.
 */
function restoreFocusIfDropped(target: HTMLElement | null): void {
  const active = document.activeElement;
  if ((!active || active === document.body) && target?.isConnected) {
    target.focus({ preventScroll: true });
  }
}

interface AnchorRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The `...` menu button on the right side of the pane title bar. */
export function PaneMenuButton(props: PaneMenuProps) {
  const portalContainer = usePortalContainer();
  const triggerId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pointerOpenedRef = useRef(false);
  const pendingKeyboardFocusRef = useRef(false);
  const [session, setSession] = useState<{
    readonly open: boolean;
    readonly rect: AnchorRect;
  } | null>(null);

  function openMenu(keyboard: boolean): void {
    pendingKeyboardFocusRef.current = keyboard;
    const box = triggerRef.current?.getBoundingClientRect();
    setSession({
      open: true,
      rect: box
        ? { left: box.left, top: box.top, width: box.width, height: box.height }
        : { left: 0, top: 0, width: 24, height: 24 },
    });
  }

  const isOpen = session?.open ?? false;

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        aria-label="Pane menu"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        data-state={isOpen ? "open" : "closed"}
        data-slot="dropdown-menu-trigger"
        data-pane-menu=""
        className={TRIGGER_CLASS}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.ctrlKey) return;
          if (isOpen) {
            pendingKeyboardFocusRef.current = false;
            setSession((current) => (current ? { ...current, open: false } : null));
            return;
          }
          pointerOpenedRef.current = true;
          event.preventDefault();
          openMenu(false);
        }}
        onClick={(event) => {
          if (pointerOpenedRef.current) {
            pointerOpenedRef.current = false;
            return;
          }
          if (!isOpen) openMenu(event.detail === 0);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
            event.preventDefault();
            pointerOpenedRef.current = false;
            openMenu(true);
          }
        }}
      >
        <Ellipsis data-chrome-paint="" className="size-3.5" aria-hidden="true" />
      </button>
      {session &&
        typeof document !== "undefined" &&
        createPortal(
          <DropdownMenu
            open={session.open}
            onOpenChange={(nextOpen) => {
              setSession((current) => (current ? { ...current, open: nextOpen } : null));
            }}
          >
            <DropdownMenuTrigger asChild>
              <span
                aria-hidden="true"
                tabIndex={-1}
                className="pointer-events-none fixed"
                style={session.rect}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              aria-labelledby={triggerId}
              onFocus={(event) => {
                if (pendingKeyboardFocusRef.current && event.target === event.currentTarget) {
                  pendingKeyboardFocusRef.current = false;
                  focusFirstMenuItem(event.currentTarget);
                }
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                pendingKeyboardFocusRef.current = false;
                restoreFocusIfDropped(triggerRef.current);
                setSession(null);
              }}
            >
              <PaneMenuItems {...props} />
            </DropdownMenuContent>
          </DropdownMenu>,
          portalContainer ?? document.body,
        )}
    </>
  );
}

/** Opens the same menu items on right-click anywhere inside the pane without mounting an idle Radix ContextMenu wrapper. */
export function PaneContextMenu({ children, ...props }: PaneMenuProps & { children: ReactNode }) {
  const portalContainer = usePortalContainer();
  const [timers] = useState(() => new Set<ReturnType<typeof setTimeout>>());
  const [session, setSession] = useState<{
    readonly open: boolean;
    readonly x: number;
    readonly y: number;
    readonly previousFocus: HTMLElement | null;
  } | null>(null);

  useEffect(
    () => () => {
      clearAllTouchTimers(timers);
    },
    [timers],
  );

  function openAt(x: number, y: number): void {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSession({ open: true, x, y, previousFocus });
  }

  function handleContextMenu(event: ReactMouseEvent<HTMLElement>): void {
    if (event.defaultPrevented) return;
    clearAllTouchTimers(timers);
    event.preventDefault();
    openAt(event.clientX, event.clientY);
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLElement>): void {
    if (event.defaultPrevented || event.pointerType === "mouse") return;
    clearAllTouchTimers(timers);
    const { clientX, clientY } = event;
    const timer = setTimeout(() => {
      timers.delete(timer);
      openAt(clientX, clientY);
    }, TOUCH_LONG_PRESS_MS);
    timers.add(timer);
  }

  function handlePointerCancelOrEnd(event: ReactPointerEvent<HTMLElement>): void {
    if (event.pointerType !== "mouse") clearAllTouchTimers(timers);
  }

  const trigger = isValidElement<HTMLAttributes<HTMLElement>>(children) ? (
    cloneElement(children, {
      style: { WebkitTouchCallout: "none", ...children.props.style },
      onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
        children.props.onContextMenu?.(event);
        handleContextMenu(event);
      },
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        children.props.onPointerDown?.(event);
        handlePointerDown(event);
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        children.props.onPointerMove?.(event);
        handlePointerCancelOrEnd(event);
      },
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => {
        children.props.onPointerCancel?.(event);
        handlePointerCancelOrEnd(event);
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        children.props.onPointerUp?.(event);
        handlePointerCancelOrEnd(event);
      },
    })
  ) : (
    <span onContextMenu={handleContextMenu}>{children}</span>
  );

  return (
    <>
      {trigger}
      {session &&
        typeof document !== "undefined" &&
        createPortal(
          <DropdownMenu
            open={session.open}
            onOpenChange={(nextOpen) => {
              setSession((current) => (current ? { ...current, open: nextOpen } : null));
            }}
          >
            <DropdownMenuTrigger asChild>
              <span
                aria-hidden="true"
                tabIndex={-1}
                className="pointer-events-none fixed"
                style={{ left: session.x, top: session.y, width: 0, height: 0 }}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="right"
              sideOffset={2}
              align="start"
              aria-label="Pane menu"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                restoreFocusIfDropped(session.previousFocus);
                setSession(null);
              }}
            >
              <PaneMenuItems {...props} />
            </DropdownMenuContent>
          </DropdownMenu>,
          portalContainer ?? document.body,
        )}
    </>
  );
}
