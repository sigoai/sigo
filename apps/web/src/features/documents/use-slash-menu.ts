import type { Editor } from "@tiptap/core";
import type { RefObject } from "react";

import {
  applyDocumentSlashItem,
  filterDocumentSlashItems,
  findDocumentSlashCommand,
  type ActiveDocumentSlashCommand,
  type DocumentSlashItem,
} from "./document-slash-menu.tsx";
import { useEditorMenu, type EditorMenu } from "./use-editor-menu.ts";

// The `/` menu of every rich-text editor: Documents, Task descriptions, Project briefs, and comments.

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

export type SlashMenu = EditorMenu<DocumentSlashItem>;

/** The greatest height of `.sigo-doc-slash-menu`. */
const MENU_HEIGHT = 540;

export function useSlashMenu({
  containerRef,
  readOnly,
  find = findDocumentSlashCommand,
  onPickImage,
  initialOpen = false,
}: SlashMenuOptions): SlashMenu {
  return useEditorMenu({
    containerRef,
    height: MENU_HEIGHT,
    readOnly,
    find,
    itemsOf: ({ query }) =>
      filterDocumentSlashItems(query, { includeImage: onPickImage !== undefined }),
    apply: (editor, command, item) => applyDocumentSlashItem(editor, command, item.id, onPickImage),
    initialCommand: initialOpen ? { from: 0, to: 0, query: "" } : undefined,
  });
}
