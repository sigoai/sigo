import type {
  InboxEntry,
  InboxHelper,
  InboxRow,
  TerminalReference,
} from "@sigo/terminals/contract";
import { Link } from "@tanstack/react-router";
import { BellOff, ChevronDown, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import {
  AgentMark,
  cn,
  nestGuideLevels,
  SplitSidebarNestGuide,
  StatusDot,
  statusLabel,
  statusTone,
  UnreadTitle,
} from "../../ui/index.ts";
import { terminalRouteLink } from "../environment/computer-links.ts";
import { LoanMark } from "../lending/loan-mark.tsx";
import { useAccountInbox } from "./account-inbox.ts";
import { EntryContextMenu, EntryMenuButton, type MarkEntry } from "./inbox-entry-menu.tsx";
import { entryFolder, type AccountInboxView, type InboxListGroup } from "./inbox-view.ts";

// Agent rows of the sidebar (DeskShell board, `agentSort=need`): 26px group heads in the color of
// their state, 30px rows, 26px rows for helpers. A row only opens its terminal; answers are given on
// the first page.

const META = "text-caption text-fg-subtle";
const HIDDEN_BY_MENU =
  "transition-opacity group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[data-state=open]]:opacity-0";

export function rowKey({ environmentId, coreId, terminalId }: TerminalReference) {
  return `${environmentId}:${coreId}:${terminalId}`;
}

export function inboxGroupLabel(group: InboxListGroup): string {
  if (group === "pinned") return "Pinned";
  return group === "snoozed" ? "Snoozed" : statusLabel(group);
}

function groupTone(group: InboxListGroup): string {
  return group === "pinned" || group === "snoozed" || group === "idle"
    ? "text-fg-muted"
    : statusTone(group);
}

function elapsed(since: number | null, now: number) {
  if (since === null) return "";
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

export function InboxGroup({
  group,
  count,
  open,
  onToggle,
  children,
}: {
  group: InboxListGroup;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section
      aria-label={inboxGroupLabel(group)}
      data-slot="inbox-group"
      data-group={group}
      className="flex flex-col gap-px"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          "flex h-6.5 w-full cursor-pointer items-center gap-1.5 rounded-row border-0 bg-transparent px-2.25 text-label font-medium outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
          groupTone(group),
        )}
      >
        <span>{inboxGroupLabel(group)}</span>
        <span className="flex-1 text-left font-normal text-fg-subtle">{count}</span>
        <Chevron aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
      </button>
      {open && children}
    </section>
  );
}

/** One agent and its helpers. */
export function AgentRows({
  row: { entry, helpers },
  computer,
  current,
}: {
  row: InboxRow;
  computer: string | undefined;
  /** Terminal of the page in front. */
  current: string | undefined;
}) {
  const depths = helpers.map(({ depth }) => depth);
  return (
    <>
      <EntryRow entry={entry} computer={computer} current={current} />
      {helpers.length > 0 && (
        <div role="group" aria-label={`Helpers of ${entry.title}`} className="flex flex-col gap-px">
          {helpers.map((helper, index) => (
            <HelperRow
              key={rowKey(helper.reference)}
              entry={helper}
              guide={nestGuideLevels(depths, index)}
              current={current}
            />
          ))}
        </div>
      )}
    </>
  );
}

function question({ group, permission, message }: InboxEntry): string | undefined {
  if (group !== "attention") return undefined;
  if (!permission) return message ?? undefined;
  return [permission.question, permission.command].filter(Boolean).join(" ");
}

function EntryRow({
  entry,
  computer,
  current,
}: {
  entry: InboxEntry;
  computer: string | undefined;
  current: string | undefined;
}) {
  const { mark: onMarkEntry, now } = useAccountInbox();
  const onMark: MarkEntry = (action) => onMarkEntry(entry, action);
  const key = rowKey(entry.reference);
  const unread = !entry.mark.read;
  const place = entryFolder(entry);
  const asks = question(entry);
  return (
    <EntryContextMenu entry={entry} onMark={onMark}>
      <div className="group relative flex items-center">
        <Link
          {...terminalRouteLink(entry.reference)}
          data-slot="inbox-row"
          data-terminal-id={entry.reference.terminalId}
          aria-current={current === key ? "page" : undefined}
          title={[entry.title, place, computer, asks].filter(Boolean).join("\n")}
          onClick={() => {
            if (unread) onMark("read");
          }}
          className="flex h-7.5 min-w-0 flex-1 items-center gap-2.25 rounded-row px-2.25 text-body text-fg! no-underline! outline-none group-has-[[data-state=open]]:bg-fill-hover hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus aria-[current=page]:bg-fill-selected"
        >
          <AgentMark agent={entry.agent} fallback="agent" />
          <span className="flex min-w-0 flex-1 items-baseline gap-1">
            {(place || computer) && (
              <span data-slot="inbox-place" className="max-w-1/2 flex-none truncate">
                {place || computer}
              </span>
            )}
            {(place || computer) && (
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
          <span className={cn("flex-none", META, HIDDEN_BY_MENU)}>{elapsed(entry.since, now)}</span>
          <StatusDot status={entry.group} pingKey={key} spin className={HIDDEN_BY_MENU} />
        </Link>
        <div className="pointer-events-none absolute right-1 group-focus-within:pointer-events-auto group-hover:pointer-events-auto">
          <EntryMenuButton entry={entry} onMark={onMark} />
        </div>
      </div>
    </EntryContextMenu>
  );
}

function helperInset(depth: number) {
  return { paddingInlineStart: `calc(var(--spacing) * ${8.5 + 3.5 * (depth - 1)})` };
}

function HelperRow({
  entry,
  guide,
  current,
}: {
  entry: InboxHelper;
  guide: readonly boolean[];
  current: string | undefined;
}) {
  const { mark, now } = useAccountInbox();
  const key = rowKey(entry.reference);
  const unread = !entry.mark.read;
  return (
    <Link
      {...terminalRouteLink(entry.reference)}
      data-slot="inbox-helper"
      data-terminal-id={entry.reference.terminalId}
      aria-current={current === key ? "page" : undefined}
      title={[entry.title, question(entry)].filter(Boolean).join("\n")}
      onClick={() => {
        if (unread) mark(entry, "read");
      }}
      style={helperInset(entry.depth)}
      className="relative flex h-6.5 items-center gap-2 rounded-row pr-2.25 text-body text-fg-muted! no-underline! outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus aria-[current=page]:bg-fill-selected"
    >
      <SplitSidebarNestGuide continues={guide} />
      <AgentMark agent={entry.agent} fallback="agent" size="sm" />
      <UnreadTitle data-slot="inbox-title" unread={unread} className="min-w-0 flex-1">
        {entry.title}
      </UnreadTitle>
      <span className={cn("flex-none", META)}>{elapsed(entry.since, now)}</span>
      <StatusDot status={entry.group} pingKey={key} spin />
    </Link>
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
      <p className="m-0 px-2.25 pb-1 text-caption text-fg-subtle">{away.reason}</p>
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
                <span className="flex-none text-caption">{statusLabel(entry.group)}</span>
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
