import * as React from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible.tsx";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

interface SplitSidebarSection {
  /** Section title (text inside the collapsible trigger). */
  title: React.ReactNode;
  /** Adornment after the title, such as a count badge; rendered inside the trigger so it is announced together. */
  adornment?: React.ReactNode;
  /** Independent control on the right side of the section header (e.g., "All computers" filter or "+" button); outside the trigger and focusable on its own. */
  action?: React.ReactNode;
  /** Optional wrapper around the header row (e.g., a ContextMenuTrigger for section header menus). */
  wrapHeader?: (header: React.ReactNode) => React.ReactNode;
  content: React.ReactNode;
  /** Controlled open state; falls back to uncontrolled state via `defaultOpen` (defaults to open). */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Keep content mounted when collapsed (visually hidden); use when content holds always-active listeners such as keyboard shortcuts. */
  keepMounted?: boolean;
  /** Section container `data-slot`, used for shell and acceptance targeting. */
  slot?: string;
}

interface SplitSidebarProps extends Omit<React.ComponentProps<"nav">, "children"> {
  /** Optional leading section above Spaces (Bots on DeskShell per Decision 0051). */
  leading?: SplitSidebarSection | undefined;
  /** Top section: capped at 45% height (Spaces on DeskShell). */
  top: SplitSidebarSection;
  /** Bottom section: fills the remaining height (Inbox on DeskShell). */
  bottom: SplitSidebarSection;
}

function SectionChevron() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="flex-none opacity-0 transition-[transform,opacity] group-hover/split-trigger:opacity-100 group-focus-visible/split-trigger:opacity-100 group-data-[state=closed]/split-trigger:-rotate-90 group-data-[state=closed]/split-trigger:opacity-100"
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

function Section({ section, className }: { section: SplitSidebarSection; className: string }) {
  const {
    title,
    adornment,
    action,
    wrapHeader,
    content,
    open,
    defaultOpen = true,
    onOpenChange,
    keepMounted,
  } = section;
  const header = (
    <div className="group/split-head flex h-6 flex-none items-center gap-1.5 pr-0.5">
      <CollapsibleTrigger className="group/split-trigger flex h-6 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent px-2 text-left text-label font-semibold text-fg-subtle outline-none hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus">
        {title}
        {adornment}
        <SectionChevron />
      </CollapsibleTrigger>
      {action}
    </div>
  );
  return (
    <Collapsible
      data-slot={section.slot ?? "split-sidebar-section"}
      {...(open === undefined ? { defaultOpen } : { open })}
      {...(onOpenChange && { onOpenChange })}
      // The right padding matches the sidebar's, so the scrollbar reaching into it is not clipped.
      className={cn("-mr-2.5 flex min-h-0 flex-col gap-1.5 overflow-hidden pr-2.5", className)}
    >
      {wrapHeader ? wrapHeader(header) : header}
      {/* Fixed section header; only the content area scrolls (DeskShell board). */}
      <CollapsibleContent
        data-slot="split-sidebar-scroll"
        {...(keepMounted && { forceMount: true as const })}
        {...thinScrollPointer}
        // Rows truncate to the sidebar width, so a section only ever scrolls down. The scrollbar sits out in the
        // sidebar's right padding: the scroller reaches into it and keeps a stable gutter, so rows never change width.
        className="thin-scroll -mr-2.5 flex min-h-0 flex-1 [scrollbar-gutter:stable] flex-col gap-1.5 overflow-x-hidden overflow-y-auto data-[state=closed]:hidden"
      >
        {content}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Two-section sidebar (DeskShell board, decision 0055 / 0058): Spaces on top (up to 45% height)
 * and Inbox below filling the remaining height, separated by whitespace with no divider lines;
 * each collapses and scrolls independently while keeping its header pinned.
 */
function SplitSidebar({ leading, top, bottom, className, ...props }: SplitSidebarProps) {
  return (
    <nav
      data-slot="split-sidebar"
      className={cn("flex min-h-0 flex-1 flex-col gap-3.5 overflow-hidden px-2.5", className)}
      {...props}
    >
      {leading && <Section section={leading} className="max-h-[35%] flex-none" />}
      <Section section={top} className="max-h-[45%] flex-none" />
      <Section section={bottom} className="flex-1" />
    </nav>
  );
}

export { SplitSidebar };
export type { SplitSidebarProps, SplitSidebarSection };
