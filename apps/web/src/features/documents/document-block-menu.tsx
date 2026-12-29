import { Check, MessageSquare, ChevronRight, Copy, Repeat2, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import {
  cn,
  OVERLAY_ITEM_CLASS,
  OVERLAY_SEPARATOR_CLASS,
  overlayContentVariants,
} from "../../ui/index.ts";
import {
  DOCUMENT_TURN_INTO_ITEMS,
  type DocumentTurnIntoBlockId,
} from "./document-block-actions.ts";

// Accessible block actions popover anchored to the left-gutter six-dot drag handle (SIGO-796, Decision 0077).

export interface DocumentBlockMenuProps {
  readonly open: boolean;
  readonly anchor: { readonly x: number; readonly y: number } | null;
  readonly canTurnInto: boolean;
  readonly activeTurnIntoId: DocumentTurnIntoBlockId | null;
  readonly onTurnInto: (targetId: DocumentTurnIntoBlockId) => void;
  readonly onComment?: (() => void) | undefined;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
  readonly onClose: () => void;
}

const MENU_WIDTH_ESTIMATE = 208;
const MENU_HEIGHT_ESTIMATE = 160;
const SUBMENU_WIDTH_ESTIMATE = 224;
const SUBMENU_HEIGHT_ESTIMATE = 360;
const VIEWPORT_MARGIN = 8;

function clampMenuAnchor(
  anchor: { readonly x: number; readonly y: number },
  width: number,
  height: number,
): { readonly left: number; readonly top: number } {
  if (typeof window === "undefined") return { left: anchor.x, top: anchor.y };
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
  return {
    left: Math.min(Math.max(VIEWPORT_MARGIN, anchor.x), maxLeft),
    top: Math.min(Math.max(VIEWPORT_MARGIN, anchor.y), maxTop),
  };
}

function moveFocusIn(container: HTMLDivElement | null, direction: 1 | -1): void {
  const items = Array.from(
    container?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
  );
  if (items.length === 0) return;
  const currentIndex = items.findIndex((item) => item === window.document.activeElement);
  const nextIndex = currentIndex < 0 ? 0 : (currentIndex + direction + items.length) % items.length;
  items[nextIndex]?.focus();
}

export function DocumentBlockMenu({
  open,
  anchor,
  canTurnInto,
  activeTurnIntoId,
  onTurnInto,
  onDuplicate,
  onComment,
  onDelete,
  onClose,
}: DocumentBlockMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  const [turnIntoOpen, setTurnIntoOpen] = useState(false);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) setTurnIntoOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current?.contains(target) || submenuRef.current?.contains(target)) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    first?.focus();
  }, [open]);

  if (!open || !anchor) return null;

  const mainPos = clampMenuAnchor(anchor, MENU_WIDTH_ESTIMATE, MENU_HEIGHT_ESTIMATE);
  const mainStyle = {
    "--doc-menu-x": String(Math.round(mainPos.left)),
    "--doc-menu-y": String(Math.round(mainPos.top)),
  } as CSSProperties;

  const preferredSubLeft =
    typeof window !== "undefined" &&
    mainPos.left + MENU_WIDTH_ESTIMATE + 6 + SUBMENU_WIDTH_ESTIMATE >
      window.innerWidth - VIEWPORT_MARGIN
      ? mainPos.left - SUBMENU_WIDTH_ESTIMATE - 6
      : mainPos.left + MENU_WIDTH_ESTIMATE + 6;
  const subPos = clampMenuAnchor(
    { x: preferredSubLeft, y: mainPos.top },
    SUBMENU_WIDTH_ESTIMATE,
    SUBMENU_HEIGHT_ESTIMATE,
  );
  const subStyle = {
    "--doc-menu-x": String(Math.round(subPos.left)),
    "--doc-menu-y": String(Math.round(subPos.top)),
  } as CSSProperties;

  // Hand-rolled menu on the shared row (decision 0166); the pointer fills a row as Radix's focus-follows-pointer would.
  const itemClass = cn(
    OVERLAY_ITEM_CLASS,
    "w-full border-0 bg-transparent text-left hover:bg-fill-strong",
  );

  const content = (
    <>
      <div
        ref={menuRef}
        role="menu"
        aria-label="Block actions"
        data-slot="document-block-menu"
        style={mainStyle}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            moveFocusIn(menuRef.current, 1);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            moveFocusIn(menuRef.current, -1);
          } else if (event.key === "ArrowRight" && canTurnInto) {
            event.preventDefault();
            setTurnIntoOpen(true);
            requestAnimationFrame(() => {
              submenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
            });
          }
        }}
        className={cn(
          overlayContentVariants(),
          "sigo-doc-row-menu fixed box-border w-52 text-body",
        )}
      >
        {canTurnInto && (
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={turnIntoOpen}
            data-slot="document-block-turn-into-trigger"
            className={cn(itemClass, turnIntoOpen && "bg-fill-strong")}
            onMouseEnter={() => setTurnIntoOpen(true)}
            onClick={() => setTurnIntoOpen(true)}
          >
            <Repeat2 aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.5} />
            <span className="min-w-0 flex-1">Turn into</span>
            <ChevronRight
              aria-hidden="true"
              className="size-3 flex-none text-fg-subtle"
              strokeWidth={1.6}
            />
          </button>
        )}

        {onComment && (
          <button
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={() => {
              onClose();
              onComment();
            }}
          >
            <MessageSquare aria-hidden className="size-3.5" />
            Comment
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          data-slot="document-block-duplicate"
          className={itemClass}
          onMouseEnter={() => setTurnIntoOpen(false)}
          onClick={() => {
            onClose();
            onDuplicate();
          }}
        >
          <Copy aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.5} />
          <span className="min-w-0 flex-1">Duplicate</span>
        </button>

        <div role="separator" className={OVERLAY_SEPARATOR_CLASS} />

        <button
          type="button"
          role="menuitem"
          data-slot="document-block-delete"
          className={itemClass}
          onMouseEnter={() => setTurnIntoOpen(false)}
          onClick={() => {
            onClose();
            onDelete();
          }}
        >
          <Trash2 aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.5} />
          <span className="min-w-0 flex-1">Delete</span>
        </button>
      </div>

      {canTurnInto && turnIntoOpen && (
        <div
          ref={submenuRef}
          role="menu"
          aria-label="Turn into"
          data-slot="document-block-turn-into-menu"
          style={subStyle}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              moveFocusIn(submenuRef.current, 1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              moveFocusIn(submenuRef.current, -1);
            } else if (event.key === "ArrowLeft") {
              event.preventDefault();
              setTurnIntoOpen(false);
              menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
            }
          }}
          className={cn(
            overlayContentVariants(),
            "thin-scroll sigo-doc-row-menu sigo-doc-block-submenu fixed box-border w-56 overflow-y-auto text-body",
          )}
        >
          {DOCUMENT_TURN_INTO_ITEMS.map((item) => {
            const targetId = item.id as DocumentTurnIntoBlockId;
            const isActive = activeTurnIntoId === targetId;
            const isSolidToggle = item.id === "toggle";
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-turn-into-id={targetId}
                data-active={isActive ? "true" : undefined}
                className={itemClass}
                onClick={() => {
                  onClose();
                  onTurnInto(targetId);
                }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill={isSolidToggle ? "currentColor" : "none"}
                  stroke={isSolidToggle ? "none" : "currentColor"}
                  strokeWidth={isSolidToggle ? undefined : 1.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="flex-none"
                >
                  <path d={item.iconPath} />
                </svg>
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {isActive && (
                  <Check
                    aria-hidden="true"
                    className="size-3.5 flex-none text-current"
                    strokeWidth={2}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </>
  );

  return typeof window === "undefined" ? content : createPortal(content, window.document.body);
}
