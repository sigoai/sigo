import { formatRelativeTime, helperFoldLabel, type AgentTail } from "@sigo/commands/agent-groups";
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { Link } from "@tanstack/react-router";
import { BellOff, ChevronDown, ChevronRight, Clock } from "lucide-react";
import { useState, type ReactNode } from "react";

import { FoldTail } from "../../ui/fold-tail.tsx";
import {
  AgentMark,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  cn,
  nestGuideLevels,
  SplitSidebarNestGuide,
  StatusDot,
  statusLabel,
  UnreadTitle,
} from "../../ui/index.ts";
import { terminalRouteLink } from "../environment/computer-links.ts";
import { LoanMark } from "../lending/loan-mark.tsx";
import type { SidebarAgent } from "../shell/sidebar/agents.ts";
import { RenameField } from "../workbench/rename-field.tsx";
import { useAccountInbox } from "./account-inbox.ts";
import { useSelection } from "./agent-selection.tsx";
import { EntryContextMenu, EntryMenuButton, type MarkEntry } from "./inbox-entry-menu.tsx";
import { entryFolder, type AccountInboxView } from "./inbox-view.ts";

// Agent rows of the sidebar (DeskShell board). A helper stays below its agent until folded.
const META = "text-label text-fg-subtle";
const HIDDEN_BY_MENU =
  "transition-opacity group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-state=open]]:opacity-0";

export function rowKey({ environmentId, coreId, terminalId }: TerminalReference) {
  return `${environmentId}:${coreId}:${terminalId}`;
}

export function InboxGroup({
  label,
  group,
  count,
  tail,
  open,
  onToggle,
  menu,
  children,
}: {
  label: string;
  group: string;
  count: number;
  tail: AgentTail | null;
  open: boolean;
  onToggle: () => void;
  menu?: ReactNode;
  children: ReactNode;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  const header = (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex h-6.5 w-full cursor-pointer items-center gap-1.5 rounded-row border-0 bg-transparent px-2.25 text-label text-fg-subtle outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <span className="min-w-0 truncate">{label}</span>
      <span className="flex-1 text-left tabular-nums">{count}</span>
      {!open && tail && <FoldTail tail={tail} />}
      <Chevron aria-hidden="true" className="size-3 flex-none" />
    </button>
  );
  return (
    <section
      aria-label={label}
      data-slot="inbox-group"
      data-group={group}
      className="flex flex-col gap-px"
    >
      {menu ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{header}</ContextMenuTrigger>
          <ContextMenuContent>{menu}</ContextMenuContent>
        </ContextMenu>
      ) : (
        header
      )}
      {open && children}
    </section>
  );
}

export function AgentRows({
  rows,
  current,
  withPlace,
  onToggle,
}: {
  rows: readonly (SidebarAgent & { expanded: boolean | null })[];
  current: string | undefined;
  withPlace: boolean;
  onToggle: (key: string, open: boolean) => void;
}) {
  const depths = rows.map(({ helper }) => helper?.depth ?? 0);
  return rows.map((row, index) =>
    row.helper ? (
      <HelperRow
        key={row.key}
        row={row}
        depth={row.helper.depth}
        guide={nestGuideLevels(depths, index)}
        current={current}
      />
    ) : (
      <EntryRow
        key={row.key}
        row={row}
        current={current}
        withPlace={withPlace}
        onToggle={onToggle}
      />
    ),
  );
}

function question({ group, permission, message }: InboxEntry): string | undefined {
  if (group !== "attention") return undefined;
  if (!permission) return message ?? undefined;
  return [permission.question, permission.command].filter(Boolean).join(" ");
}

function EntryRow({
  row,
  current,
  withPlace,
  onToggle,
}: {
  row: SidebarAgent & { expanded: boolean | null };
  current: string | undefined;
  withPlace: boolean;
  onToggle: (key: string, open: boolean) => void;
}) {
  const { entry, key, expanded, state } = row;
  const { selection, rename } = useSelection();
  const [renaming, setRenaming] = useState(false);
  const menu = { row, onRename: () => setRenaming(true) };
  const { mark: onMarkEntry, now, view } = useAccountInbox();
  const onMark: MarkEntry = (action) => onMarkEntry(entry, action);
  const unread = !entry.mark.read;
  const place = withPlace ? row.place.name : undefined;
  const computer = view.computerNames.get(entry.reference.environmentId);
  const asks = question(entry);
  const status = state === "needs" ? "attention" : state === "working" ? "active" : state;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <EntryContextMenu {...menu}>
      <div className="group relative flex items-center">
        <Link
          {...terminalRouteLink(entry.reference)}
          data-slot="inbox-row"
          data-selected={selection.has(key)}
          data-terminal-id={entry.reference.terminalId}
          aria-current={current === key ? "page" : undefined}
          title={[entry.title, place, computer, asks].filter(Boolean).join("\n")}
          onKeyDown={(event) => {
            if (expanded === null || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
            event.preventDefault();
            onToggle(key, event.key === "ArrowRight");
          }}
          onClick={(event) => {
            if (selection.press(key, event)) return;
            if (unread) onMark("read");
          }}
          className={cn(
            "flex h-7.5 min-w-0 flex-1 items-center gap-2.25 rounded-row px-2.25 text-body text-fg! no-underline! outline-none group-has-[[data-state=open]]:bg-fill-hover hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus aria-[current=page]:bg-fill-selected",
            expanded !== null && "pr-8",
            selection.has(key) && "bg-fill-selected hover:bg-fill-selected",
          )}
        >
          <AgentMark agent={entry.agent} fallback="agent" />
          <span className="flex min-w-0 flex-1 items-baseline gap-1">
            {place && (
              <span data-slot="inbox-place" className="max-w-1/2 flex-none truncate">
                {place}
              </span>
            )}
            {place && (
              <span aria-hidden="true" className="flex-none text-fg-subtle">
                ·
              </span>
            )}
            <UnreadTitle
              data-slot="inbox-title"
              unread={unread}
              className={unread ? "text-fg" : "text-fg-muted"}
            >
              {entry.title}
            </UnreadTitle>
            {entry.mark.muted && (
              <span className="flex flex-none self-center text-fg-subtle" title="Muted">
                <BellOff className="size-3" aria-hidden="true" />
                <span className="sr-only">Muted</span>
              </span>
            )}
          </span>
          {entry.loan && <LoanMark loan={entry.loan} />}
          <span className={cn("flex-none", META, HIDDEN_BY_MENU)}>
            {formatRelativeTime(row.since, now)}
          </span>
          {status === "snoozed" ? (
            <Clock
              aria-label="Reminder set"
              className={cn("size-3.5 flex-none text-fg-subtle", HIDDEN_BY_MENU)}
            />
          ) : (
            <StatusDot status={status} pingKey={key} spin className={HIDDEN_BY_MENU} />
          )}
        </Link>
        {expanded !== null && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={helperFoldLabel(expanded)}
            title={helperFoldLabel(expanded)}
            onClick={() => onToggle(key, !expanded)}
            className="absolute right-1 grid size-6 cursor-pointer place-items-center rounded-inner border-0 bg-transparent text-fg-subtle hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <Chevron aria-hidden="true" className="size-3" />
          </button>
        )}
        <div
          className={cn(
            "pointer-events-none absolute right-1 group-focus-within:pointer-events-auto group-hover:pointer-events-auto",
            expanded !== null && "right-7",
          )}
        >
          <EntryMenuButton {...menu} />
        </div>
        {renaming && (
          <RenameField
            name={entry.title}
            onDone={(name) => {
              setRenaming(false);
              if (name !== undefined && name.trim() !== entry.title) rename(row, name.trim());
            }}
          />
        )}
      </div>
    </EntryContextMenu>
  );
}

function helperInset(depth: number) {
  return { paddingInlineStart: `calc(var(--spacing) * ${8.5 + 3.5 * (depth - 1)})` };
}

function HelperRow({
  row,
  depth,
  guide,
  current,
}: {
  row: SidebarAgent;
  depth: number;
  guide: readonly boolean[];
  current: string | undefined;
}) {
  const { mark, now } = useAccountInbox();
  const { selection } = useSelection();
  const { entry, key } = row;
  const unread = !entry.mark.read;
  return (
    <EntryContextMenu row={row}>
      <Link
        {...terminalRouteLink(entry.reference)}
        data-slot="inbox-helper"
        data-selected={selection.has(key)}
        data-terminal-id={entry.reference.terminalId}
        aria-current={current === key ? "page" : undefined}
        title={[entry.title, question(entry)].filter(Boolean).join("\n")}
        onClick={(event) => {
          if (selection.press(key, event)) return;
          if (unread) mark(entry, "read");
        }}
        style={helperInset(depth)}
        className={cn(
          "relative flex h-6.5 items-center gap-2 rounded-row pr-2.25 text-body text-fg-muted! no-underline! outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus aria-[current=page]:bg-fill-selected",
          selection.has(key) && "bg-fill-selected hover:bg-fill-selected",
        )}
      >
        <SplitSidebarNestGuide continues={guide} />
        <AgentMark agent={entry.agent} fallback="agent" size="sm" />
        <UnreadTitle data-slot="inbox-title" unread={unread} className="min-w-0 flex-1">
          {entry.title}
        </UnreadTitle>
        <span className={cn("flex-none", META)}>{formatRelativeTime(entry.since ?? 0, now)}</span>
        <StatusDot status={entry.group} pingKey={key} spin />
      </Link>
    </EntryContextMenu>
  );
}

/** A computer that cannot be reached: its last agents, their last state, and why they do not open. */
export function AwayComputerRows({ away }: { away: AccountInboxView["away"][number] }) {
  return (
    <section
      aria-label={`${away.name}, ${away.note}`}
      data-slot="inbox-away"
      data-environment-id={away.id}
      className="flex flex-col gap-px"
    >
      <h3 className="m-0 flex h-6.5 items-center gap-1.5 px-2.25 text-label font-medium text-fg-muted">
        <span className="min-w-0 truncate">{away.name}</span>
        <span className="flex-none font-normal text-fg-subtle">{away.note}</span>
      </h3>
      <p className="m-0 px-2.25 pb-1 text-label text-fg-subtle">{away.reason}</p>
      {away.rows.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-px p-0">
          {away.rows
            .flatMap(({ entry, helpers }) => [entry, ...helpers])
            .map((entry) => (
              <li
                key={rowKey(entry.reference)}
                data-slot="inbox-away-row"
                title={[entry.title, entryFolder(entry), away.reason].filter(Boolean).join("\n")}
                className="flex h-7.5 min-w-0 items-center gap-2.25 px-2.25 text-body text-fg-subtle"
              >
                <AgentMark agent={entry.agent} fallback="agent" />
                <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                <span className="flex-none text-label">{statusLabel(entry.group)}</span>
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
