import type { BotTaskInboxEntry } from "@sigo/bots/contract";
import {
  sameTerminalReference,
  type InboxEntry,
  type InboxHelper,
  type InboxMarkAction,
  type InboxSection,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { AgentMark, BotAvatar, StatusDot, statusLabel, UnreadTitle } from "../../ui/index.ts";
import { botLink } from "../bots/bot-links.ts";
import { terminalLink } from "../terminals/terminal-links.ts";
import { agentLabel } from "../workbench/pane-status.ts";
import { useInboxRowSelected } from "../workbench/pending-choice.ts";
import { terminalSpaceKey } from "../workbench/terminal-spaces.ts";
import { useTerminalChosen } from "../workbench/use-workbench-selection.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { applyMark } from "./inbox-entry-menu.tsx";
import { InboxEntryMenu, MutedBadge } from "./inbox-entry-menu.tsx";
import { inboxTerminalKey } from "./inbox-visible-order.ts";

// Sidebar Inbox rows (`MainCards` board): helper agents nest under parent entries and unread titles
// stay bold (UnreadTitle). Callers provide marks and open handlers.

export function entryKey({ reference }: { reference: TerminalReference }) {
  return inboxTerminalKey(reference);
}

/**
 * Marks an entry as read when opened (still opens if marking fails; retries next open). The entry may reside on
 * another computer (SIGO-112), so the link targets that computer's workbench for in-app router navigation.
 */
export function useReadOnOpen() {
  const client = useWorkbench();
  return (entry: InboxEntry | undefined) => {
    // Detached helpers can be displayed under Idle while their completion is still unseen.
    // The viewer acknowledges completed turns once the terminal frame is visible.
    if (entry && !entry.mark.read && entry.state !== "done" && entry.state !== "idle")
      applyMark(client, entry, "read", () => undefined);
  };
}

function elapsed(since: number | null, now: number) {
  if (since === null) return "";
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

function folderName(cwd: string | null) {
  return cwd?.split("/").findLast(Boolean) ?? "";
}

type OpenEntry = (event: MouseEvent, entry: InboxEntry) => void;

export interface CurrentInboxItem {
  reference: TerminalReference;
  peek?: true;
}

export function currentMarker(current: CurrentInboxItem | undefined, reference: TerminalReference) {
  return current && sameTerminalReference(current.reference, reference) ? true : undefined;
}

/**
 * Screen readers follow the committed scene; background highlight follows the pending selection on the next frame
 * after click (ADR-0025 revision). When local presentation switches in place, each row subscribes only to whether
 * it is about to receive focus (SIGO-290), updating immediately on click and following the focused terminal once registered.
 */
function useRowCurrent(current: CurrentInboxItem | undefined, reference: TerminalReference) {
  const marker = currentMarker(current, reference);
  const chosen = useTerminalChosen(reference, marker !== undefined);
  const selected = useInboxRowSelected(reference, chosen);
  return {
    "aria-current": marker,
    "data-selected": (current?.peek ? marker !== undefined : selected) || undefined,
  };
}

interface RowProps {
  entry: InboxEntry;
  current: CurrentInboxItem | undefined;
  now: number;
  onMark: (entry: InboxEntry, action: InboxMarkAction) => void;
  onOpen: OpenEntry;
  /** Name of the Space containing this terminal (F4); undefined if not in any Pane, falling back to directory name. */
  spaceNames: ReadonlyMap<string, string>;
}

function EntryRow({ entry, current, now, onMark, onOpen, spaceNames }: RowProps) {
  const spaceName = spaceNames.get(
    terminalSpaceKey(entry.reference.coreId, entry.reference.address),
  );
  const message = entry.group === "attention" ? entry.message : null;
  const unread = !entry.mark.read;
  const selection = useRowCurrent(current, entry.reference);
  const tip = message ? `${entry.title}: ${message}` : entry.title;
  return (
    <div className="group relative flex items-center">
      <Link
        {...terminalLink(entry.reference)}
        data-slot="inbox-row"
        data-inbox-entry={entryKey(entry)}
        data-group={entry.group}
        data-unread={unread}
        title={tip}
        aria-description={message ?? undefined}
        {...selection}
        onClick={(event) => onOpen(event, entry)}
        className="flex h-7.5 min-w-0 flex-1 items-center gap-2 rounded-row px-2 text-body text-fg no-underline hover:bg-fill-hover data-selected:bg-fill-selected"
      >
        <AgentMark agent={agentLabel(entry.agent)} fallback="agent" />
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <UnreadTitle
            data-slot="inbox-title"
            unread={unread}
            className={unread ? "text-fg" : "text-fg-muted"}
          >
            {entry.title}
          </UnreadTitle>
          {entry.mark.muted && <MutedBadge />}
          <span data-slot="inbox-space" className="max-w-[45%] flex-none truncate text-fg-subtle">
            {spaceName ?? folderName(entry.cwd)}
          </span>
        </span>
        <span
          className={
            entry.group === "idle"
              ? "flex-none text-caption leading-4.5 text-fg-subtle transition-opacity group-focus-within:opacity-0 group-hover:opacity-0"
              : "flex-none text-caption leading-4.5 text-fg-subtle"
          }
        >
          {elapsed(entry.since, now)}
        </span>
        <StatusDot
          status={entry.group}
          pingKey={entryKey(entry)}
          spin
          className="ml-0.5 transition-opacity group-focus-within:opacity-0 group-hover:opacity-0"
        />
      </Link>
      <div className="pointer-events-none absolute top-1/2 right-1 -translate-y-1/2 group-focus-within:pointer-events-auto group-hover:pointer-events-auto">
        <InboxEntryMenu entry={entry} onMark={onMark} />
      </div>
    </div>
  );
}

function HelperRow({
  entry,
  current,
  now,
  onOpen,
}: {
  entry: InboxHelper;
  current: CurrentInboxItem | undefined;
  now: number;
  onOpen: OpenEntry;
}) {
  const unread = !entry.mark.read;
  const selection = useRowCurrent(current, entry.reference);
  return (
    <Link
      {...terminalLink(entry.reference)}
      data-slot="inbox-helper"
      data-inbox-entry={entryKey(entry)}
      data-group={entry.group}
      data-unread={unread}
      {...selection}
      onClick={(event) => onOpen(event, entry)}
      style={{ marginInlineStart: `calc(var(--spacing) * ${2 + 3.5 * (entry.depth - 1)})` }}
      className="flex h-6 items-center gap-2 rounded-row border-s border-line-hair pr-2 pl-3.75 text-body-sm text-fg-muted no-underline hover:bg-fill-hover data-selected:bg-fill-selected"
    >
      <AgentMark agent={agentLabel(entry.agent)} fallback="agent" size="sm" />
      <UnreadTitle data-slot="inbox-title" unread={unread} className="min-w-0 flex-1">
        {entry.title}
      </UnreadTitle>
      <span className="flex-none text-caption text-fg-subtle">{elapsed(entry.since, now)}</span>
      <StatusDot status={entry.group} pingKey={entryKey(entry)} spin className="ml-0.5" />
    </Link>
  );
}

function BotTaskInboxRow({
  entry,
  now,
  onOpenBotTask,
}: {
  entry: BotTaskInboxEntry;
  now: number;
  onOpenBotTask: (entry: BotTaskInboxEntry) => void;
}) {
  const titleText = `#${entry.taskNumber} ${entry.title}`;
  return (
    <Link
      {...botLink(entry.environmentId, entry.botId)}
      data-slot="inbox-bot-task-row"
      data-bot-id={entry.botId}
      data-task-id={entry.taskId}
      data-group={entry.inboxGroup}
      data-unread={entry.unread}
      title={`${titleText} · ${entry.botName}`}
      onClick={() => onOpenBotTask(entry)}
      className="flex h-7.5 min-w-0 items-center gap-2 rounded-row px-2 text-body text-fg no-underline hover:bg-fill-hover"
    >
      <BotAvatar seed={entry.botAvatar.seed} tone={entry.botAvatar.tone} size="xs" />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <UnreadTitle
          data-slot="inbox-title"
          unread={entry.unread}
          className={entry.unread ? "text-fg" : "text-fg-muted"}
        >
          {titleText}
        </UnreadTitle>
        <span data-slot="inbox-bot-name" className="max-w-[38%] flex-none truncate text-fg-subtle">
          {entry.botName}
        </span>
      </span>
      <span className="flex-none text-caption leading-4.5 text-fg-subtle">
        {elapsed(entry.since, now)}
      </span>
      <StatusDot status={entry.inboxGroup} spin className="ml-0.5" />
    </Link>
  );
}

export const EMPTY_BOT_TASKS: readonly BotTaskInboxEntry[] = [];

export function GroupList({
  section,
  botRows = EMPTY_BOT_TASKS,
  leadingRows,
  leadingCount = 0,
  label = statusLabel(section.group),
  open,
  onToggle,
  current,
  now,
  onMark,
  onOpen,
  onOpenBotTask,
  spaceNames,
}: {
  section: InboxSection;
  /** BotTask rows projected into this canonical Inbox group (Decision 0049). */
  botRows?: readonly BotTaskInboxEntry[];
  /** Account-level Workspace Inbox rows rendered at the top of `Needs you` and `Done` (Decision 0105). */
  leadingRows?: ReactNode;
  leadingCount?: number;
  /** Group label; Snoozed is named separately rather than by status group. */
  label?: string;
  open: boolean;
  onToggle: () => void;
  current: CurrentInboxItem | undefined;
  now: number;
  onMark: (entry: InboxEntry, action: InboxMarkAction) => void;
  onOpen: OpenEntry;
  onOpenBotTask?: (entry: BotTaskInboxEntry) => void;
  spaceNames: ReadonlyMap<string, string>;
}) {
  const totalRows = leadingCount + section.rows.length + botRows.length;
  return (
    <section aria-label={label} data-group={section.group} className="flex flex-col gap-0.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="group/group-trigger flex h-5.5 cursor-pointer items-center gap-1.5 rounded-row border-0 bg-transparent px-2 text-caption font-medium text-fg-subtle hover:bg-fill-hover"
      >
        <span>{label}</span>
        <span>{totalRows}</span>
        <ChevronDown
          className={
            open
              ? "size-3 opacity-0 transition-opacity group-hover/group-trigger:opacity-100 group-focus-visible/group-trigger:opacity-100"
              : "size-3 -rotate-90"
          }
          aria-hidden="true"
        />
      </button>
      {open && leadingRows}
      {open &&
        botRows.map((entry) => (
          <BotTaskInboxRow
            key={`bot:${entry.taskId}`}
            entry={entry}
            now={now}
            onOpenBotTask={(item) => onOpenBotTask?.(item)}
          />
        ))}
      {open &&
        section.rows.map(({ entry, helpers }) => (
          <div key={entryKey(entry)} className="flex flex-col gap-px">
            <EntryRow
              entry={entry}
              current={current}
              now={now}
              onMark={onMark}
              onOpen={onOpen}
              spaceNames={spaceNames}
            />
            {helpers.length > 0 && (
              <div role="group" aria-label={`Helpers for ${entry.title}`} className="flex flex-col">
                {helpers.map((helper) => (
                  <HelperRow
                    key={entryKey(helper)}
                    entry={helper}
                    current={current}
                    now={now}
                    onOpen={onOpen}
                  />
                ))}
              </div>
            )}
          </div>
        ))}
    </section>
  );
}
