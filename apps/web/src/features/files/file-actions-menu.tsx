import type { FilesEntryKind, FilesFileKind } from "@sigo/files/contract";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";

// Shared file action menu descriptor and renderers for Files rail row context menu and Peek More menu
// (Decision 0081, DeskFiles `menu` board, FilePeek board, SIGO-431):
// Exact order: Peek, Open as pane, [sep], Insert path (with target terminal name), Copy path,
// Copy relative path, [sep], Open in editor (local only), Reveal in Finder (local only).
// Binary files in Peek keep ONLY Reveal in Finder (local only) and Copy path (never Open as pane).

export type FileActionId =
  | "peek"
  | "open-as-pane"
  | "insert-path"
  | "copy-path"
  | "copy-relative-path"
  | "open-in-editor"
  | "reveal-in-finder";

export type FileActionMenuEntry =
  | {
      readonly kind: "item";
      readonly id: FileActionId;
      readonly label: string;
      readonly note?: string | undefined;
      readonly disabled?: boolean | undefined;
    }
  | { readonly kind: "separator"; readonly id: string };

export interface BuildFileActionMenuOptions {
  readonly surface: "rail" | "peek";
  readonly entryKind: FilesEntryKind;
  readonly fileKind?: FilesFileKind | undefined;
  readonly gone?: boolean | undefined;
  readonly offline?: boolean | undefined;
  /** True ONLY on this computer via Desktop Host (hidden on Web, other Computers, and Remote machines). */
  readonly canOpenLocally: boolean;
  /** False when File pane pinning is release-gated off (defaults to `true`). */
  readonly canOpenAsPane?: boolean | undefined;
  readonly targetTerminalName?: string | undefined;
  readonly canInsertPath: boolean;
}

export function buildFileActionMenuItems(
  options: BuildFileActionMenuOptions,
): readonly FileActionMenuEntry[] {
  const {
    surface,
    entryKind,
    fileKind,
    gone = false,
    offline = false,
    canOpenLocally,
    canOpenAsPane = true,
    targetTerminalName,
    canInsertPath,
  } = options;

  // Binary files in Peek keep only Reveal in Finder (local only) and Copy path (never Open as pane).
  if (surface === "peek" && fileKind === "binary") {
    const items: FileActionMenuEntry[] = [];
    if (canOpenLocally && !gone) {
      items.push({ kind: "item", id: "reveal-in-finder", label: "Reveal in Finder" });
    }
    items.push({ kind: "item", id: "copy-path", label: "Copy path", note: "⌥⌘C" });
    return items;
  }

  // Directory rows in the Files rail support path actions and local Reveal in Finder.
  if (entryKind === "dir") {
    const items: FileActionMenuEntry[] = [
      {
        kind: "item",
        id: "insert-path",
        label: "Insert path",
        note: targetTerminalName,
        disabled: !canInsertPath,
      },
      { kind: "item", id: "copy-path", label: "Copy path", note: "⌥⌘C" },
      { kind: "item", id: "copy-relative-path", label: "Copy relative path" },
    ];
    if (canOpenLocally) {
      items.push(
        { kind: "separator", id: "sep-local" },
        { kind: "item", id: "reveal-in-finder", label: "Reveal in Finder" },
      );
    }
    return items;
  }

  const items: FileActionMenuEntry[] = [
    { kind: "item", id: "peek", label: "Peek", note: "Space", disabled: offline },
  ];
  if (canOpenAsPane && !gone && fileKind !== "binary") {
    items.push({
      kind: "item",
      id: "open-as-pane",
      label: "Open as pane",
      note: "↵",
      disabled: offline,
    });
  }
  items.push(
    { kind: "separator", id: "sep-path" },
    {
      kind: "item",
      id: "insert-path",
      label: "Insert path",
      note: targetTerminalName,
      disabled: !canInsertPath,
    },
    { kind: "item", id: "copy-path", label: "Copy path", note: "⌥⌘C" },
    { kind: "item", id: "copy-relative-path", label: "Copy relative path" },
  );
  if (canOpenLocally && !gone) {
    items.push(
      { kind: "separator", id: "sep-local" },
      { kind: "item", id: "open-in-editor", label: "Open in editor" },
      { kind: "item", id: "reveal-in-finder", label: "Reveal in Finder" },
    );
  }
  return items;
}

export interface FileActionHandlers {
  readonly onPeek?: (() => void) | undefined;
  readonly onOpenAsPane?: (() => void) | undefined;
  readonly onInsertPath?: (() => void) | undefined;
  readonly onCopyPath?: (() => void) | undefined;
  readonly onCopyRelativePath?: (() => void) | undefined;
  readonly onOpenInEditor?: (() => void) | undefined;
  readonly onRevealInFinder?: (() => void) | undefined;
}

function invokeFileAction(id: FileActionId, handlers: FileActionHandlers): void {
  switch (id) {
    case "peek":
      handlers.onPeek?.();
      return;
    case "open-as-pane":
      handlers.onOpenAsPane?.();
      return;
    case "insert-path":
      handlers.onInsertPath?.();
      return;
    case "copy-path":
      handlers.onCopyPath?.();
      return;
    case "copy-relative-path":
      handlers.onCopyRelativePath?.();
      return;
    case "open-in-editor":
      handlers.onOpenInEditor?.();
      return;
    case "reveal-in-finder":
      handlers.onRevealInFinder?.();
      return;
  }
}

export interface FilesRowContextMenuProps {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly items: readonly FileActionMenuEntry[];
  readonly handlers: FileActionHandlers;
  readonly onClose: () => void;
}

const MENU_WIDTH = 236;
const MENU_EDGE_MARGIN = 8;

/** Positioned accessible context menu for Files rail rows (DeskFiles `menu` board). */
export function FilesRowContextMenu({
  name,
  x,
  y,
  items,
  handlers,
  onClose,
}: FilesRowContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ readonly left: number; readonly top: number }>({
    left: x,
    top: y,
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    const width = el?.offsetWidth || MENU_WIDTH;
    const height = el?.offsetHeight || 240;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
    const vh = typeof window !== "undefined" ? window.innerHeight : 900;
    const left = Math.max(MENU_EDGE_MARGIN, Math.min(x, vw - width - MENU_EDGE_MARGIN));
    const top = Math.max(MENU_EDGE_MARGIN, Math.min(y, vh - height - MENU_EDGE_MARGIN));
    setPosition({ left, top });
  }, [x, y, items.length]);

  useEffect(() => {
    const firstEnabled = menuRef.current?.querySelector<HTMLButtonElement>(
      'button[role="menuitem"]:not(:disabled)',
    );
    firstEnabled?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    function onPointerDown(event: PointerEvent): void {
      const node = event.target instanceof Node ? event.target : null;
      if (node && menuRef.current?.contains(node)) return;
      onClose();
    }
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

  function moveFocus(delta: 1 | -1 | "first" | "last"): void {
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not(:disabled)',
      ) ?? [],
    );
    if (buttons.length === 0) return;
    if (delta === "first") {
      buttons[0]?.focus({ preventScroll: true });
      return;
    }
    if (delta === "last") {
      buttons.at(-1)?.focus({ preventScroll: true });
      return;
    }
    const currentIndex = buttons.findIndex((button) => button === document.activeElement);
    const nextIndex =
      currentIndex < 0
        ? delta > 0
          ? 0
          : buttons.length - 1
        : (currentIndex + delta + buttons.length) % buttons.length;
    buttons[nextIndex]?.focus({ preventScroll: true });
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        moveFocus(1);
        return;
      case "ArrowUp":
        event.preventDefault();
        moveFocus(-1);
        return;
      case "Home":
        event.preventDefault();
        moveFocus("first");
        return;
      case "End":
        event.preventDefault();
        moveFocus("last");
        return;
      case "Tab":
        event.preventDefault();
        onClose();
        return;
      default:
        return;
    }
  }

  const content = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`${name} actions`}
      data-slot="files-row-menu"
      data-positioned="fixed"
      className="files-action-menu"
      style={{ left: position.left, top: position.top }}
      onKeyDown={handleMenuKeyDown}
    >
      {items.map((entry) =>
        entry.kind === "separator" ? (
          <div key={entry.id} role="separator" className="files-action-menu-sep" />
        ) : (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            data-file-action={entry.id}
            className="files-action-menu-item"
            onClick={() => {
              invokeFileAction(entry.id, handlers);
              onClose();
            }}
          >
            <span className="files-action-menu-label">{entry.label}</span>
            {entry.note && <span className="files-action-menu-note">{entry.note}</span>}
          </button>
        ),
      )}
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}

export interface FilePeekMoreMenuProps {
  readonly name: string;
  readonly items: readonly FileActionMenuEntry[];
  readonly handlers: FileActionHandlers;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly trigger: React.ReactNode;
}

/** Peek header "More actions" dropdown menu sharing the exact item builder and styling as the row context menu. */
export function FilePeekMoreMenu({
  name,
  items,
  handlers,
  onOpenChange,
  trigger,
}: FilePeekMoreMenuProps) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label={`${name} actions`}
        data-slot="file-peek-menu"
        className="files-action-menu"
      >
        {items.map((entry) =>
          entry.kind === "separator" ? (
            <DropdownMenuSeparator key={entry.id} className="files-action-menu-sep" />
          ) : (
            <DropdownMenuItem
              key={entry.id}
              disabled={entry.disabled}
              data-file-action={entry.id}
              className="files-action-menu-item"
              onSelect={() => invokeFileAction(entry.id, handlers)}
            >
              <span className="files-action-menu-label">{entry.label}</span>
              {entry.note && <span className="files-action-menu-note">{entry.note}</span>}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
