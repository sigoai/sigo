import type { Editor } from "@tiptap/core";
import { useRef, useState, type RefObject } from "react";

import { measureSlashMenuPosition } from "../tasks/task-collab-description-helpers.ts";

// A menu that opens for what is typed in a rich-text editor: `/` for blocks, `@` and `#` in a comment. The
// menu never has the focus. The editor passes its keys here and tells it about every change.

/** The typed text that opened the menu, and what follows its sign. */
export interface EditorMenuCommand {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

/** Under the line of the command, or over it, no higher than the room there. */
export type EditorMenuPosition =
  | { readonly top: number; readonly left: number }
  | { readonly bottom: number; readonly left: number; readonly maxHeight: number };

interface OpenMenu<Command, Item> {
  readonly command: Command;
  readonly items: readonly Item[];
  readonly selectedIndex: number;
  readonly position: EditorMenuPosition;
}

export interface EditorMenuOptions<Command extends EditorMenuCommand, Item> {
  /** The positioned element that the menu is placed in. */
  readonly containerRef: RefObject<HTMLDivElement | null>;
  /** The greatest height of the menu. */
  readonly height: number;
  /** Keeps the menu under the start of the command, this far to its left. Without it the menu follows the caret. */
  readonly startInset?: number | undefined;
  readonly readOnly?: boolean | undefined;
  readonly find: (editor: Editor) => Command | null;
  readonly itemsOf: (command: Command) => readonly Item[];
  readonly apply: (editor: Editor, command: Command, item: Item) => void;
  /** Shows the menu for this command before anything is typed. */
  readonly initialCommand?: Command | undefined;
}

export interface EditorMenuProps<Item> {
  readonly items: readonly Item[];
  readonly selectedIndex: number;
  readonly position: EditorMenuPosition;
  readonly onSelectIndex: (index: number) => void;
  readonly onSelectItem: (item: Item) => void;
}

export interface EditorMenu<Item> {
  /** Call after every change of the text or the selection. */
  readonly sync: (editor: Editor) => void;
  /** Returns true when the open menu used the key. */
  readonly handleKeyDown: (event: KeyboardEvent) => boolean;
  readonly isOpen: () => boolean;
  /** Closes the menu until the text or the selection changes. What Esc closed stays closed. */
  readonly close: () => void;
  /** What to draw, or null while the menu is closed. */
  readonly menuProps: EditorMenuProps<Item> | null;
}

const INITIAL_POSITION = { top: 32, left: 0 } as const;
/** The distance of a menu from its line and from the edge of the window. */
const MENU_GAP = 6;

function placeMenu(
  editor: Editor,
  container: HTMLDivElement | null,
  pos: number,
  height: number,
): EditorMenuPosition {
  const below = measureSlashMenuPosition(editor, container, pos);
  const box = container?.getBoundingClientRect();
  if (!box || box.height === 0) return below;
  const line = editor.view.coordsAtPos(pos);
  const roomBelow = window.innerHeight - line.bottom - 2 * MENU_GAP;
  const roomAbove = line.top - 2 * MENU_GAP;
  // A field at the end of a page, such as the one for a comment, has its room above.
  if (roomBelow >= height || roomBelow >= roomAbove) return below;
  return {
    bottom: Math.round(box.bottom - line.top + MENU_GAP),
    left: below.left,
    maxHeight: Math.min(height, roomAbove),
  };
}

export function useEditorMenu<Command extends EditorMenuCommand, Item>({
  containerRef,
  height,
  startInset,
  readOnly = false,
  find,
  itemsOf,
  apply,
  initialCommand,
}: EditorMenuOptions<Command, Item>): EditorMenu<Item> {
  const editorRef = useRef<Editor | null>(null);
  // Keys arrive between renders, so the handlers read the ref and the menu draws the state.
  const openRef = useRef<OpenMenu<Command, Item> | null>(null);
  const dismissedFromRef = useRef<number | null>(null);
  const [open, setOpen] = useState<OpenMenu<Command, Item> | null>(() =>
    initialCommand
      ? {
          command: initialCommand,
          items: itemsOf(initialCommand),
          selectedIndex: 0,
          position: INITIAL_POSITION,
        }
      : null,
  );

  function show(next: OpenMenu<Command, Item> | null) {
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
    const items = dismissedFromRef.current === command.from ? [] : itemsOf(command);
    if (items.length === 0) {
      show(null);
      return;
    }
    const previous = openRef.current;
    const position = placeMenu(
      editor,
      containerRef.current,
      startInset === undefined ? command.to : command.from,
      height,
    );
    show({
      command,
      items,
      selectedIndex:
        previous?.command.from === command.from
          ? Math.min(previous.selectedIndex, items.length - 1)
          : 0,
      position: { ...position, left: Math.max(0, position.left - (startInset ?? 0)) },
    });
  }

  function choose(item: Item) {
    const editor = editorRef.current;
    const command = openRef.current?.command;
    if (!editor || !command) return;
    dismissedFromRef.current = null;
    show(null);
    apply(editor, command, item);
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

  const shown = readOnly ? null : open;
  return {
    sync,
    handleKeyDown,
    isOpen: () => openRef.current !== null,
    close: () => show(null),
    menuProps: shown && {
      items: shown.items,
      selectedIndex: shown.selectedIndex,
      position: shown.position,
      onSelectIndex: (selectedIndex) => {
        if (openRef.current) show({ ...openRef.current, selectedIndex });
      },
      onSelectItem: choose,
    },
  };
}
