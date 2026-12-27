import type { Editor } from "@tiptap/core";
import { useRef, useState, type RefObject } from "react";

import { measureSlashMenuPosition } from "../tasks/task-collab-description-helpers.ts";
import {
  applyDocumentSlashItem,
  filterDocumentSlashItems,
  findDocumentSlashCommand,
  type ActiveDocumentSlashCommand,
  type DocumentSlashItem,
  type DocumentSlashMenuPosition,
  type DocumentSlashMenuProps,
} from "./document-slash-menu.tsx";

// The `/` menu of every rich-text editor: Documents, Task descriptions, Project briefs, and comments.
// The menu never has the focus. The editor passes its keys here and tells it about every change.

interface OpenSlashMenu {
  readonly command: ActiveDocumentSlashCommand;
  readonly items: readonly DocumentSlashItem[];
  readonly selectedIndex: number;
  readonly position: DocumentSlashMenuPosition;
}

export interface SlashMenuOptions {
  /** The positioned element that the menu is placed in. */
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly readOnly?: boolean | undefined;
  /** Where a `/` opens the menu. By default only at the start of a block. */
  readonly find?: ((editor: Editor) => ActiveDocumentSlashCommand | null) | undefined;
  /** Opens the file picker for `Image`. The item is left out when this is missing. */
  readonly onPickImage?: (() => void) | undefined;
  readonly initialOpen?: boolean | undefined;
}

export interface SlashMenu {
  /** Call after every change of the text or the selection. */
  readonly sync: (editor: Editor) => void;
  /** Returns true when the open menu used the key. */
  readonly handleKeyDown: (event: KeyboardEvent) => boolean;
  readonly isOpen: () => boolean;
  /** What to draw, or null while the menu is closed. */
  readonly menuProps: DocumentSlashMenuProps | null;
}

const INITIAL_POSITION = { top: 32, left: 0 } as const;

/** The menu's greatest height (`.sigo-doc-slash-menu`), and its distance from the line and the edge of the window. */
const MENU_HEIGHT = 540;
const MENU_GAP = 6;

function placeMenu(
  editor: Editor,
  container: HTMLDivElement | null,
  pos: number,
): DocumentSlashMenuPosition {
  const below = measureSlashMenuPosition(editor, container, pos);
  const box = container?.getBoundingClientRect();
  if (!box || box.height === 0) return below;
  const line = editor.view.coordsAtPos(pos);
  const roomBelow = window.innerHeight - line.bottom - 2 * MENU_GAP;
  const roomAbove = line.top - 2 * MENU_GAP;
  // A field at the end of a page, such as the one for a comment, has its room above.
  if (roomBelow >= MENU_HEIGHT || roomBelow >= roomAbove) return below;
  return {
    bottom: Math.round(box.bottom - line.top + MENU_GAP),
    left: below.left,
    maxHeight: Math.min(MENU_HEIGHT, roomAbove),
  };
}

export function useSlashMenu({
  containerRef,
  readOnly = false,
  find = findDocumentSlashCommand,
  onPickImage,
  initialOpen = false,
}: SlashMenuOptions): SlashMenu {
  const editorRef = useRef<Editor | null>(null);
  // Keys arrive between renders, so the handlers read the ref and the menu draws the state.
  const openRef = useRef<OpenSlashMenu | null>(null);
  const dismissedFromRef = useRef<number | null>(null);
  const [open, setOpen] = useState<OpenSlashMenu | null>(() =>
    initialOpen
      ? {
          command: { from: 0, to: 0, query: "" },
          items: filterDocumentSlashItems("", { includeImage: onPickImage !== undefined }),
          selectedIndex: 0,
          position: INITIAL_POSITION,
        }
      : null,
  );

  function show(next: OpenSlashMenu | null) {
    openRef.current = next;
    setOpen(next);
  }

  function sync(editor: Editor) {
    editorRef.current = editor;
    const command = readOnly ? null : find(editor);
    if (!command) {
      dismissedFromRef.current = null;
      show(null);
      return;
    }
    const items = filterDocumentSlashItems(command.query, {
      includeImage: onPickImage !== undefined,
    });
    if (dismissedFromRef.current === command.from || items.length === 0) {
      show(null);
      return;
    }
    const previous = openRef.current;
    show({
      command,
      items,
      selectedIndex:
        previous?.command.from === command.from
          ? Math.min(previous.selectedIndex, items.length - 1)
          : 0,
      position: placeMenu(editor, containerRef.current, command.to),
    });
  }

  function choose(item: DocumentSlashItem) {
    const editor = editorRef.current;
    const command = openRef.current?.command;
    if (!editor || !command) return;
    dismissedFromRef.current = null;
    show(null);
    applyDocumentSlashItem(editor, command, item.id, onPickImage);
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    const current = openRef.current;
    if (!current || readOnly) return false;
    const { items, selectedIndex } = current;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      show({ ...current, selectedIndex: (selectedIndex + delta + items.length) % items.length });
    } else if (event.key === "Enter") {
      const item = items[selectedIndex];
      if (item) choose(item);
    } else if (event.key === "Escape") {
      dismissedFromRef.current = current.command.from;
      show(null);
    } else {
      return false;
    }
    event.preventDefault();
    return true;
  }

  return {
    sync,
    handleKeyDown,
    isOpen: () => openRef.current !== null,
    menuProps:
      open && !readOnly
        ? {
            items: open.items,
            selectedIndex: open.selectedIndex,
            position: open.position,
            onSelectIndex: (selectedIndex) => {
              if (openRef.current) show({ ...openRef.current, selectedIndex });
            },
            onSelectItem: choose,
          }
        : null,
  };
}
