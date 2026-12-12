import type { Editor } from "@tiptap/core";
import {
  CheckSquare,
  Code2,
  Heading2,
  Image as ImageIcon,
  List,
  ListOrdered,
  TextQuote,
} from "lucide-react";
import type { ComponentType } from "react";

import { cn } from "../../ui/index.ts";

// `/` Slash block insert menu matching DeskTaskDetail (`slash` state; Decision 0077, 0124, SIGO-655).

export type SlashBlockId =
  | "heading"
  | "todo"
  | "bullet-list"
  | "ordered-list"
  | "code"
  | "quote"
  | "image";

export interface SlashBlockItem {
  readonly id: SlashBlockId;
  readonly name: string;
  readonly hint: string;
  readonly keywords: readonly string[];
  readonly icon: ComponentType<{ readonly className?: string; readonly "aria-hidden"?: boolean }>;
}

export const SLASH_BLOCK_ITEMS: readonly SlashBlockItem[] = [
  {
    id: "heading",
    name: "Heading",
    hint: "A section title",
    keywords: ["heading", "h1", "h2", "title", "section"],
    icon: Heading2,
  },
  {
    id: "todo",
    name: "To-do",
    hint: "Track a checklist",
    keywords: ["todo", "tasklist", "checklist", "checkbox", "task", "check"],
    icon: CheckSquare,
  },
  {
    id: "bullet-list",
    name: "Bullet list",
    hint: "Bulleted list",
    keywords: ["bullet", "list", "unordered", "ul"],
    icon: List,
  },
  {
    id: "ordered-list",
    name: "Numbered list",
    hint: "Numbered list",
    keywords: ["numbered", "ordered", "list", "ol"],
    icon: ListOrdered,
  },
  {
    id: "code",
    name: "Code",
    hint: "Monospaced snippet",
    keywords: ["code", "codeblock", "snippet", "pre"],
    icon: Code2,
  },
  {
    id: "quote",
    name: "Quote",
    hint: "Call out a line",
    keywords: ["quote", "blockquote", "callout"],
    icon: TextQuote,
  },
  {
    id: "image",
    name: "Image",
    hint: "Upload or paste",
    keywords: ["image", "photo", "picture", "upload", "img"],
    icon: ImageIcon,
  },
];

export interface ActiveSlashCommand {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

/** Filters slash block items by name, hint, or keyword. */
export function filterSlashBlockItems(
  query: string,
  options?: { readonly includeImage?: boolean | undefined },
): readonly SlashBlockItem[] {
  const includeImage = options?.includeImage !== false;
  const available = includeImage
    ? SLASH_BLOCK_ITEMS
    : SLASH_BLOCK_ITEMS.filter((item) => item.id !== "image");
  const normalized = query.trim().toLowerCase();
  if (!normalized) return available;
  return available.filter(
    (item) =>
      item.name.toLowerCase().includes(normalized) ||
      item.hint.toLowerCase().includes(normalized) ||
      item.keywords.some((kw) => kw.includes(normalized)),
  );
}

/**
 * Inspects the current Tiptap selection and returns the active `/` slash command trigger
 * when the caret sits right after `/<query>` at the start of a text block or after whitespace.
 */
export function findActiveSlashCommand(editor: Editor): ActiveSlashCommand | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if ($from.parent.type.name === "codeBlock") return null;

  const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\0", "\0");
  const match = /(?:^|\s)\/([a-zA-Z0-9-]*)$/.exec(textBefore);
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
  const chain = editor.chain().focus().deleteRange({ from: command.from, to: command.to });
  switch (itemId) {
    case "heading":
      chain.toggleHeading({ level: 2 }).run();
      return;
    case "todo":
      chain.toggleTaskList().run();
      return;
    case "bullet-list":
      chain.toggleBulletList().run();
      return;
    case "ordered-list":
      chain.toggleOrderedList().run();
      return;
    case "code":
      chain.toggleCodeBlock().run();
      return;
    case "quote":
      chain.toggleBlockquote().run();
      return;
    case "image":
      chain.run();
      onPickImage?.();
  }
}

export interface TaskSlashMenuProps {
  readonly items: readonly SlashBlockItem[];
  readonly selectedIndex: number;
  readonly onSelectIndex: (index: number) => void;
  readonly onSelectItem: (item: SlashBlockItem) => void;
  readonly position?: { readonly top: number; readonly left: number } | undefined;
}

export function TaskSlashMenu({
  items,
  selectedIndex,
  onSelectIndex,
  onSelectItem,
  position,
}: TaskSlashMenuProps) {
  if (items.length === 0) return null;

  return (
    <div
      role="menu"
      aria-label="Insert block"
      data-slot="task-slash-menu"
      style={position ? { top: position.top, left: position.left } : undefined}
      className="absolute z-20 w-75 rounded-card bg-surface-popover p-1.5 text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
    >
      <div className="px-2 pt-1 pb-1.5 text-caption font-semibold text-fg-subtle">Blocks</div>
      {items.map((item, index) => {
        const Icon = item.icon;
        const active = index === selectedIndex;
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            data-active={active ? "true" : undefined}
            onMouseEnter={() => onSelectIndex(index)}
            onMouseDown={(event) => {
              event.preventDefault();
              onSelectItem(item);
            }}
            className={cn(
              "flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-inner border-0 px-2 text-left text-body text-fg-on-popover outline-none",
              active ? "bg-fill-selected" : "bg-transparent hover:bg-fill-hover",
            )}
          >
            <span
              aria-hidden="true"
              className="grid size-7 flex-none place-items-center rounded-inner bg-fill-regular text-fg-muted"
            >
              <Icon aria-hidden className="size-3.5" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium text-fg">{item.name}</span>
              <span className="text-label leading-4 text-fg-subtle">{item.hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
