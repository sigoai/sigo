import type { Editor } from "@tiptap/core";

import {
  cn,
  OVERLAY_FOOTER_CLASS,
  OVERLAY_ITEM_CLASS,
  OVERLAY_LABEL_CLASS,
  OVERLAY_SHORTCUT_CLASS,
  overlayContentVariants,
} from "../../ui/index.ts";

// Full `/` command menu matching DeskWorkspaceDocuments (`slash` state; Decision 0077, ADR-0069).
// Grouped into Text, Lists, and Blocks with Markdown shortcut badges and one-line descriptions.

export type DocumentSlashGroup = "Text" | "Lists" | "Blocks";

export type DocumentSlashBlockId =
  | "paragraph"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "bullet-list"
  | "ordered-list"
  | "todo"
  | "toggle"
  | "quote"
  | "callout"
  | "code"
  | "divider"
  | "image"
  | "table";

export interface DocumentSlashItem {
  readonly id: DocumentSlashBlockId;
  readonly group: DocumentSlashGroup;
  readonly name: string;
  readonly description: string;
  readonly shortcut: string;
  readonly iconPath: string;
  readonly keywords: readonly string[];
}

export interface ActiveDocumentSlashCommand {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

export const DOCUMENT_SLASH_GROUPS: readonly DocumentSlashGroup[] = ["Text", "Lists", "Blocks"];

export const DOCUMENT_SLASH_ITEMS: readonly DocumentSlashItem[] = [
  {
    id: "paragraph",
    group: "Text",
    name: "Paragraph",
    description: "Plain body text",
    shortcut: "",
    iconPath: "M3 4h10M3 8h10M3 12h6",
    keywords: ["text", "paragraph", "plain", "p"],
  },
  {
    id: "heading-1",
    group: "Text",
    name: "Heading 1",
    description: "Large section heading",
    shortcut: "#",
    iconPath: "M2.5 3.5v9M8.5 3.5v9M2.5 8h6M11.5 6l1.5-1v7.5",
    keywords: ["heading", "h1", "title", "large"],
  },
  {
    id: "heading-2",
    group: "Text",
    name: "Heading 2",
    description: "Medium section heading",
    shortcut: "##",
    iconPath: "M2.5 3.5v9M8.5 3.5v9M2.5 8h6M11 6.5a1.5 1.5 0 0 1 3 .3c0 1.2-3 2.7-3 5.2h3",
    keywords: ["heading", "h2", "subtitle", "section"],
  },
  {
    id: "heading-3",
    group: "Text",
    name: "Heading 3",
    description: "Small section heading",
    shortcut: "###",
    iconPath: "M2.5 3.5v9M8.5 3.5v9M2.5 8h6M11 5.5h3l-1.5 2a1.6 1.6 0 1 1-1.5 2.6",
    keywords: ["heading", "h3", "subsection"],
  },
  {
    id: "bullet-list",
    group: "Lists",
    name: "Bulleted list",
    description: "Unordered bullet points",
    shortcut: "-",
    iconPath: "M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01",
    keywords: ["bullet", "unordered", "list", "ul"],
  },
  {
    id: "ordered-list",
    group: "Lists",
    name: "Numbered list",
    description: "Ordered numbered steps",
    shortcut: "1.",
    iconPath: "M6.5 4h7M6.5 8h7M6.5 12h7M2.5 3l1-.5V6",
    keywords: ["numbered", "ordered", "list", "ol"],
  },
  {
    id: "todo",
    group: "Lists",
    name: "To-do list",
    description: "Track tasks with checkboxes",
    shortcut: "[]",
    iconPath: "M2.5 2.5h11v11h-11zM5.5 8.2l1.8 1.8 3.2-3.8",
    keywords: ["todo", "checklist", "checkbox", "task", "check"],
  },
  {
    id: "toggle",
    group: "Lists",
    name: "Toggle",
    description: "Collapsible section with summary",
    shortcut: "",
    iconPath: "M6 4l5 4-5 4z",
    keywords: ["toggle", "details", "collapse", "accordion", "summary"],
  },
  {
    id: "quote",
    group: "Blocks",
    name: "Quote",
    description: "Highlight a quotation",
    shortcut: ">",
    iconPath: "M3 3v10M6.5 5h6.5M6.5 8h6.5M6.5 11h4",
    keywords: ["quote", "blockquote", "citation"],
  },
  {
    id: "callout",
    group: "Blocks",
    name: "Callout",
    description: "Draw attention to a note",
    shortcut: "",
    iconPath: "M8 1.75a6.25 6.25 0 1 1 0 12.5a6.25 6.25 0 1 1 0-12.5zM8 7.25v4M8 4.75h.01",
    keywords: ["callout", "alert", "note", "tip", "warning", "caution", "info"],
  },
  {
    id: "code",
    group: "Blocks",
    name: "Code",
    description: "Syntax-highlighted code block",
    shortcut: "```",
    iconPath: "M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5",
    keywords: ["code", "codeblock", "snippet", "pre", "fence"],
  },
  {
    id: "divider",
    group: "Blocks",
    name: "Divider",
    description: "Horizontal section break",
    shortcut: "---",
    iconPath: "M2 8h12",
    keywords: ["divider", "hr", "line", "separator", "rule"],
  },
  {
    id: "image",
    group: "Blocks",
    name: "Image",
    description: "Upload or embed an image",
    shortcut: "",
    iconPath: "M2.5 3.5h11v9h-11zM2.5 10.5l3-3 3 3 2-2 3 3M10 6.25h.01",
    keywords: ["image", "photo", "picture", "upload", "img"],
  },
  {
    id: "table",
    group: "Blocks",
    name: "Table",
    description: "Structured rows and columns",
    shortcut: "",
    iconPath: "M2.5 3h11v10h-11zM2.5 6.5h11M6.5 3v10",
    keywords: ["table", "grid", "columns", "rows"],
  },
];

/** Filters Document slash items by name, description, shortcut, or keyword. */
export function filterDocumentSlashItems(
  query: string,
  options?: { readonly includeImage?: boolean | undefined },
): readonly DocumentSlashItem[] {
  const includeImage = options?.includeImage !== false;
  const available = includeImage
    ? DOCUMENT_SLASH_ITEMS
    : DOCUMENT_SLASH_ITEMS.filter((item) => item.id !== "image");
  const normalized = query.trim().toLowerCase();
  if (!normalized) return available;
  return available.filter(
    (item) =>
      item.name.toLowerCase().includes(normalized) ||
      item.description.toLowerCase().includes(normalized) ||
      item.shortcut.toLowerCase().includes(normalized) ||
      item.keywords.some((kw) => kw.includes(normalized)),
  );
}

/**
 * Returns the active `/` command trigger when typing `/` at the start of an empty block
 * (outside code blocks and table cells).
 */
export function findDocumentSlashCommand(editor: Editor): ActiveDocumentSlashCommand | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const parentName = $from.parent.type.name;
  if (parentName === "codeBlock" || parentName === "toggleSummary") return null;
  if (editor.isActive("table")) return null;

  // Trigger only when `/` starts the block and no trailing content follows the query.
  if ($from.parentOffset !== $from.parent.content.size) return null;
  const fullText = $from.parent.textBetween(0, $from.parentOffset, "\0", "\0");
  const match = /^\/([a-zA-Z0-9 -]*)$/.exec(fullText);
  if (!match) return null;

  const query = match[1] ?? "";
  const from = $from.start();
  const to = selection.from;
  if (from < 0 || to <= from) return null;
  return { from, to, query };
}

/** Applies a chosen Document slash block item, deleting the `/<query>` trigger first. */
export function applyDocumentSlashItem(
  editor: Editor,
  command: ActiveDocumentSlashCommand,
  itemId: DocumentSlashBlockId,
  onPickImage?: () => void,
): void {
  const chain = editor.chain().focus().deleteRange({ from: command.from, to: command.to });
  switch (itemId) {
    case "paragraph":
      chain.setParagraph().run();
      return;
    case "heading-1":
      chain.setHeading({ level: 1 }).run();
      return;
    case "heading-2":
      chain.setHeading({ level: 2 }).run();
      return;
    case "heading-3":
      chain.setHeading({ level: 3 }).run();
      return;
    case "bullet-list":
      chain.toggleBulletList().run();
      return;
    case "ordered-list":
      chain.toggleOrderedList().run();
      return;
    case "todo":
      chain.toggleTaskList().run();
      return;
    case "toggle":
      chain.insertToggle().run();
      return;
    case "quote":
      chain.toggleBlockquote().run();
      return;
    case "callout":
      chain.toggleCallout({ variant: "NOTE" }).run();
      return;
    case "code":
      chain.toggleCodeBlock().run();
      return;
    case "divider":
      chain.setHorizontalRule().run();
      return;
    case "image":
      chain.run();
      onPickImage?.();
      return;
    case "table":
      chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
  }
}

/** Under the line of the `/`, or over it, no higher than the room there. */
export type DocumentSlashMenuPosition =
  | { readonly top: number; readonly left: number }
  | { readonly bottom: number; readonly left: number; readonly maxHeight: number };

export interface DocumentSlashMenuProps {
  readonly items: readonly DocumentSlashItem[];
  readonly selectedIndex: number;
  readonly onSelectIndex: (index: number) => void;
  readonly onSelectItem: (item: DocumentSlashItem) => void;
  readonly position?: DocumentSlashMenuPosition | undefined;
  /** Each item's description under its name (Task detail, decision 0166) instead of one footer for the pointed item. */
  readonly describeItems?: boolean | undefined;
}

export function DocumentSlashMenu({
  items,
  selectedIndex,
  onSelectIndex,
  onSelectItem,
  position,
  describeItems = false,
}: DocumentSlashMenuProps) {
  if (items.length === 0) return null;

  const clampedIndex = Math.min(Math.max(0, selectedIndex), items.length - 1);
  const activeItem = items[clampedIndex];
  const indexById = new Map<DocumentSlashBlockId, number>();
  items.forEach((item, index) => indexById.set(item.id, index));

  return (
    <div
      role="menu"
      aria-label="Insert block"
      data-slot="document-slash-menu"
      style={position}
      className={cn(
        overlayContentVariants(),
        "thin-scroll sigo-doc-slash-menu absolute z-20 box-border w-70 overflow-y-auto",
      )}
    >
      {DOCUMENT_SLASH_GROUPS.map((group) => {
        const groupItems = items.filter((item) => item.group === group);
        if (groupItems.length === 0) return null;
        return (
          <div key={group} role="group" aria-label={group}>
            <div className={OVERLAY_LABEL_CLASS}>{group}</div>
            {groupItems.map((item) => {
              const index = indexById.get(item.id) ?? 0;
              const active = index === clampedIndex;
              const isSolidToggle = item.id === "toggle";
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  title={item.description}
                  aria-description={item.description}
                  data-slash-id={item.id}
                  data-active={active ? "true" : undefined}
                  onMouseEnter={() => onSelectIndex(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onSelectItem(item);
                  }}
                  // The pointed row follows the editor's keyboard cursor and the pointer (onMouseEnter), so only it is filled.
                  className={cn(
                    OVERLAY_ITEM_CLASS,
                    "w-full border-0 text-left",
                    describeItems && "items-start py-1.25",
                    active ? "bg-fill-strong" : "bg-transparent",
                  )}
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
                    className={cn("flex-none", describeItems && "mt-0.5")}
                  >
                    <path d={item.iconPath} />
                  </svg>
                  {describeItems ? (
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{item.name}</span>
                      <span className="truncate text-label text-fg-subtle">{item.description}</span>
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  )}
                  {item.shortcut.length > 0 && (
                    <span className={cn(OVERLAY_SHORTCUT_CLASS, "flex-none font-mono")}>
                      {item.shortcut}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
      {activeItem && !describeItems && (
        <div
          data-slot="document-slash-description"
          className={cn(OVERLAY_FOOTER_CLASS, "-mx-1 mt-1 truncate border-t border-line px-3")}
        >
          {activeItem.description}
        </div>
      )}
    </div>
  );
}
