import type { Editor } from "@tiptap/core";

import {
  DOCUMENT_SLASH_ITEMS,
  DocumentSlashMenu,
  applyDocumentSlashItem,
  filterDocumentSlashItems,
  type ActiveDocumentSlashCommand,
  type DocumentSlashBlockId,
  type DocumentSlashItem,
  type DocumentSlashMenuProps,
} from "../documents/document-slash-menu.tsx";

// `/` Slash block insert menu shared by Task descriptions, Project briefs, and New Task/Project inputs
// (Decision 0077, 0124, ADR-0069, SIGO-787 US #70). Delegates to the full 14-item M1 `DocumentSlashMenu`.

export type SlashBlockId = DocumentSlashBlockId;
export type SlashBlockItem = DocumentSlashItem;
export type ActiveSlashCommand = ActiveDocumentSlashCommand;
export type TaskSlashMenuProps = DocumentSlashMenuProps;

export const SLASH_BLOCK_ITEMS: readonly SlashBlockItem[] = DOCUMENT_SLASH_ITEMS;

/** Filters slash block items by name, description, shortcut, or keyword. */
export function filterSlashBlockItems(
  query: string,
  options?: { readonly includeImage?: boolean | undefined },
): readonly SlashBlockItem[] {
  return filterDocumentSlashItems(query, options);
}

/**
 * Inspects the current Tiptap selection and returns the active `/` slash command trigger
 * when the caret sits right after `/<query>` at the start of a text block or after whitespace
 * (outside code blocks, toggle summaries, and table cells).
 */
export function findActiveSlashCommand(editor: Editor): ActiveSlashCommand | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const parentName = $from.parent.type.name;
  if (parentName === "codeBlock" || parentName === "toggleSummary") return null;
  if (editor.isActive("table")) return null;

  const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\0", "\0");
  const match = /(?:^|\s)\/([a-zA-Z0-9 -]*)$/.exec(textBefore);
  if (!match) return null;

  const query = match[1] ?? "";
  const slashTokenLength = query.length + 1;
  const to = selection.from;
  const from = to - slashTokenLength;
  if (from < 0) return null;
  return { from, to, query };
}

/** Applies a chosen slash block item, deleting the `/query` trigger first. */
export function applySlashBlockItem(
  editor: Editor,
  command: ActiveSlashCommand,
  itemId: SlashBlockId,
  onPickImage?: () => void,
): void {
  applyDocumentSlashItem(editor, command, itemId, onPickImage);
}

export function TaskSlashMenu(props: TaskSlashMenuProps) {
  return <DocumentSlashMenu {...props} describeItems />;
}
