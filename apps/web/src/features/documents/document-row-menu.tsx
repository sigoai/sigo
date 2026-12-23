import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { ArrowRightToLine, Download, Link2, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import {
  cn,
  OVERLAY_ITEM_CLASS,
  OVERLAY_SEPARATOR_CLASS,
  overlayContentVariants,
} from "../../ui/index.ts";
import { displayDocumentTitle } from "./document-tree-model.ts";

// Document tree row context menu matching `DeskWorkspaceDocuments` `tree-menu` (Decision 0077, ADR-0069).
// Exposes controlled slots `availableOffline` / `onToggleAvailableOffline` (SIGO-800) and `onDelete` (SIGO-794).

export interface DocumentRowMenuProps {
  readonly document: WorkspaceDocumentListItem;
  readonly open: boolean;
  readonly anchor: { readonly x: number; readonly y: number } | null;
  readonly canMutate: boolean;
  readonly availableOffline?: boolean | undefined;
  readonly onToggleAvailableOffline?: (() => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
  readonly onRename: () => void;
  readonly onAddChild: () => void;
  readonly onMoveTo: () => void;
  readonly onCopyLink: () => void;
  readonly onSetIcon: () => void;
  readonly onClose: () => void;
}

const MENU_WIDTH_ESTIMATE = 240;
const MENU_HEIGHT_ESTIMATE = 276;
const VIEWPORT_MARGIN = 8;

function clampAnchor(anchor: { readonly x: number; readonly y: number }): {
  readonly left: number;
  readonly top: number;
} {
  if (typeof window === "undefined") return { left: anchor.x, top: anchor.y };
  const maxLeft = Math.max(
    VIEWPORT_MARGIN,
    window.innerWidth - MENU_WIDTH_ESTIMATE - VIEWPORT_MARGIN,
  );
  const maxTop = Math.max(
    VIEWPORT_MARGIN,
    window.innerHeight - MENU_HEIGHT_ESTIMATE - VIEWPORT_MARGIN,
  );
  return {
    left: Math.min(Math.max(VIEWPORT_MARGIN, anchor.x), maxLeft),
    top: Math.min(Math.max(VIEWPORT_MARGIN, anchor.y), maxTop),
  };
}

export function DocumentRowMenu({
  document: doc,
  open,
  anchor,
  canMutate,
  availableOffline = false,
  onToggleAvailableOffline,
  onDelete,
  onRename,
  onAddChild,
  onMoveTo,
  onCopyLink,
  onSetIcon,
  onClose,
}: DocumentRowMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose();
      }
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
    const first = menuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"], [role="menuitemcheckbox"]',
    );
    first?.focus();
  }, [open]);

  if (!open || !anchor) return null;

  const title = displayDocumentTitle(doc.title);
  const position = clampAnchor(anchor);
  const positionStyle = {
    "--doc-menu-x": String(Math.round(position.left)),
    "--doc-menu-y": String(Math.round(position.top)),
  } as CSSProperties;

  function moveFocus(direction: 1 | -1) {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"], [role="menuitemcheckbox"]',
      ) ?? [],
    );
    if (items.length === 0) return;
    const currentIndex = items.findIndex((item) => item === window.document.activeElement);
    const nextIndex =
      currentIndex < 0 ? 0 : (currentIndex + direction + items.length) % items.length;
    items[nextIndex]?.focus();
  }

  // Hand-rolled menu on the shared row (decision 0166); the pointer fills a row as Radix's focus-follows-pointer would.
  const itemClass = cn(
    OVERLAY_ITEM_CLASS,
    "w-full border-0 bg-transparent text-left hover:bg-fill-strong",
  );

  const content = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`${title} actions`}
      data-slot="document-row-menu"
      data-document-id={doc.id}
      style={positionStyle}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          moveFocus(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          moveFocus(-1);
        }
      }}
      className={cn(overlayContentVariants(), "sigo-doc-row-menu fixed box-border w-60 text-body")}
    >
      {canMutate && (
        <>
          <button
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={() => {
              onClose();
              onRename();
            }}
          >
            <Pencil aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.5} />
            <span className="min-w-0 flex-1">Rename</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={() => {
              onClose();
              onAddChild();
            }}
          >
            <Plus aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.6} />
            <span className="min-w-0 flex-1">Add Document inside</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={() => {
              onClose();
              onMoveTo();
            }}
          >
            <ArrowRightToLine aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.5} />
            <span className="min-w-0 flex-1">Move to…</span>
          </button>
        </>
      )}

      <button
        type="button"
        role="menuitem"
        className={itemClass}
        onClick={() => {
          onClose();
          onCopyLink();
        }}
      >
        <Link2 aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.5} />
        <span className="min-w-0 flex-1">Copy link</span>
      </button>

      {canMutate && (
        <button
          type="button"
          role="menuitem"
          className={itemClass}
          onClick={() => {
            onClose();
            onSetIcon();
          }}
        >
          <Sparkles aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.5} />
          <span className="min-w-0 flex-1">Set icon</span>
        </button>
      )}

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={availableOffline}
        aria-disabled={!onToggleAvailableOffline || undefined}
        className={itemClass}
        onClick={() => {
          if (!onToggleAvailableOffline) return;
          onToggleAvailableOffline();
        }}
      >
        <Download aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.5} />
        <span className="min-w-0 flex-1">Available offline</span>
        <span
          aria-hidden="true"
          className={cn(
            "box-border flex h-4 w-6.5 flex-none items-center rounded-capsule p-0.5 transition-colors",
            availableOffline ? "justify-end bg-fill-switch-on" : "justify-start bg-fill-strong",
          )}
        >
          <span className="block size-3 rounded-capsule bg-surface-card" />
        </span>
      </button>

      {canMutate && (
        <>
          <div role="separator" className={OVERLAY_SEPARATOR_CLASS} />
          <button
            type="button"
            role="menuitem"
            aria-disabled={!onDelete || undefined}
            className={itemClass}
            onClick={() => {
              onClose();
              onDelete?.();
            }}
          >
            <Trash2 aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.5} />
            <span className="min-w-0 flex-1">Delete</span>
          </button>
        </>
      )}
    </div>
  );

  return typeof window === "undefined" ? content : createPortal(content, window.document.body);
}
