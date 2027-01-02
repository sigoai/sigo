import * as React from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible.tsx";
import { cn } from "./lib/utils.ts";
import { RailScrollArea } from "./scroll-area.tsx";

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
  /** Optional section between Bots and Spaces for pinned Projects. */
  middle?: SplitSidebarSection | undefined;
  /** Top section: capped at 45% height (Spaces on DeskShell). */
  top: SplitSidebarSection | undefined;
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
    <div className="group/split-head flex h-6.5 flex-none items-center gap-0.5 pr-1">
      <CollapsibleTrigger className="group/split-trigger flex h-6.5 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent px-2.25 text-left text-label font-semibold text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus">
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
        asChild
        {...(keepMounted && { forceMount: true as const })}
        className="-mr-2.5 data-[state=closed]:hidden"
      >
        <RailScrollArea
          viewportProps={{ "data-slot": "split-sidebar-scroll" }}
          contentClassName="flex min-h-full flex-col gap-1.5"
        >
          {content}
        </RailScrollArea>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Two-section sidebar (DeskShell board, decision 0055 / 0058): Spaces on top (up to 45% height)
 * and Inbox below filling the remaining height, separated by whitespace with no divider lines;
 * each collapses and scrolls independently while keeping its header pinned.
 */
function SplitSidebar({ leading, middle, top, bottom, className, ...props }: SplitSidebarProps) {
  return (
    <nav
      data-slot="split-sidebar"
      className={cn("flex min-h-0 flex-1 flex-col gap-4.5 overflow-hidden px-2.5", className)}
      {...props}
    >
      {leading && <Section section={leading} className="max-h-[35%] flex-none" />}
      {middle && <Section section={middle} className="max-h-[20%] flex-none gap-0.5" />}
      {top && (
        <Section
          section={top}
          className={middle ? "max-h-[30%] flex-none" : "max-h-[45%] flex-none"}
        />
      )}
      <Section section={bottom} className="flex-1" />
    </nav>
  );
}

/** Inline start of the guide line for nesting level `level` (1 = under the parent row's 18px mark). */
function guideInset(level: number): React.CSSProperties {
  // Level 1 runs under the parent's mark centre (8px padding + 9px); deeper levels under the 14px mark of the row above.
  const units = level === 1 ? 4.25 : 10.25 + 3.5 * (level - 2);
  return { insetInlineStart: `calc(var(--spacing) * ${units})` };
}

/**
 * For the nested row at `index` in a flat list of nesting depths (1 = direct child), whether the guide line of each
 * level 1..depth runs on past it: a level continues while a later row sits at that level before any shallower row.
 */
function nestGuideLevels(depths: readonly number[], index: number): boolean[] {
  const later = depths.slice(index + 1);
  return Array.from({ length: depths[index] ?? 0 }, (_, offset) => {
    const level = offset + 1;
    const next = later.find((depth) => depth <= level);
    return next === level;
  });
}

/**
 * Rounded-elbow guide for a nested sidebar row (decision 0149): worktrees under their Space and helpers under their
 * agent. The row must be `relative` with its mark at the nested inset. `continues[level - 1]` draws that level's line
 * through the row; the row's own level always turns into it with an elbow, so the last child ends the line there.
 * Lines reach 1px past the row so they bridge the 2px gap between rows.
 */
function SplitSidebarNestGuide({ continues }: { continues: readonly boolean[] }) {
  const levels = continues.flatMap((runs, offset) => (runs ? [offset + 1] : []));
  return (
    <>
      {levels.map((level) => (
        <span
          key={level}
          aria-hidden="true"
          data-slot="nest-guide-line"
          style={guideInset(level)}
          className="pointer-events-none absolute -top-px -bottom-px border-s border-line"
        />
      ))}
      <span
        aria-hidden="true"
        data-slot="nest-guide-elbow"
        style={guideInset(continues.length)}
        className="pointer-events-none absolute -top-px h-3.75 w-3 rounded-es-inner border-s border-b border-line"
      />
    </>
  );
}

export { nestGuideLevels, SplitSidebar, SplitSidebarNestGuide };
export type { SplitSidebarProps, SplitSidebarSection };
