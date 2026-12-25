import { cn } from "../../../ui/index.ts";

// Row metrics of the DeskShell board: computers 26px, Spaces 30px, what is inside a Space 28px.

const ROW =
  "flex min-w-0 items-center rounded-row pr-2.5 no-underline! outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus aria-[current=page]:bg-fill-selected";

export const computerRowClass = cn(ROW, "h-6.5 flex-1 gap-2.25 pl-2.25 text-caption");
export const spaceRowClass = cn(ROW, "h-7.5 gap-2.25 pl-2.25 text-body");
export const nestedRowClass = cn(ROW, "h-7 gap-2 pl-8.5 text-body");
export const rowNoteClass = "max-w-28 flex-none truncate text-label text-fg-subtle";

export const iconButtonClass =
  "grid size-7 flex-none cursor-pointer place-items-center rounded-row border-0 bg-transparent text-fg-subtle! outline-none hover:bg-fill-hover hover:text-fg! focus-visible:ring-2 focus-visible:ring-line-focus aria-[current=page]:bg-fill-selected aria-[current=page]:text-fg!";

/**
 * A sidebar link is current only on its own page. The router marks it itself otherwise, also while
 * Workspaces or another Space of the same computer is in front.
 */
export const ownPageOnly = { exact: true } as const;
