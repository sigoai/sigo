import type { BotTaskInboxEntry } from "@sigo/bots/contract";
import {
  arrangeInbox,
  nextAttention,
  partitionSnoozed,
  sameTerminalReference,
  type InboxEntry,
  type InboxHelper,
  type InboxMarkAction,
  type InboxGroup,
  type InboxSection,
  type TerminalReference,
} from "@sigo/terminals/contract";
import type { WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";

import { AgentMark, BotAvatar, StatusDot, statusLabel, UnreadTitle } from "../../ui/index.ts";
import { OperationApprovalCard } from "../../ui/operation-approval-card.tsx";
import { botLink } from "../bots/bot-links.ts";
import { useBotInboxActions } from "../bots/bots-api.ts";
import { terminalLink } from "../terminals/terminal-links.ts";
import { useFocusedTerminal } from "../workbench/focused-terminal.ts";
import { agentLabel, waitingEntries } from "../workbench/pane-status.ts";
import { useTerminalPeek } from "../workbench/peek/terminal-peek-context.ts";
import { useInboxRowSelected } from "../workbench/pending-choice.ts";
import { useShortcut } from "../workbench/shortcuts.ts";
import { terminalSpaceKey } from "../workbench/terminal-spaces.ts";
import { useNow } from "../workbench/use-now.ts";
import { useTerminalChosen } from "../workbench/use-workbench-selection.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { decideOperationApproval, type InboxState } from "./inbox-api.ts";
import { applyMark, InboxEntryMenu, MutedBadge } from "./inbox-entry-menu.tsx";
import { inboxTerminalKey } from "./inbox-visible-order.ts";
import { useInboxNavigation, useOpenWorkbenchTerminal } from "./use-inbox-navigation.ts";
import {
  EMPTY_ACCOUNT_NOTIFICATIONS,
  EMPTY_WORKSPACE_INBOX_ITEMS,
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouRows,
  type AccountWorkspaceInboxState,
} from "./workspace-inbox-items.tsx";

// Sidebar Inbox from the MainCards board: four status sections (colors come exclusively from status-* tokens via
// StatusDot / statusTone), each independently collapsible, with helper agents nested under parent entries and
// unread titles bolded (UnreadTitle). Read, snooze, and mute states come from Environment-side Inbox marks (`mark`
// on each entry) so all Trusted devices stay consistent; snoozed entries move to a collapsed row and return to
// unread when their timer expires on the Environment.

function entryKey({ reference }: { reference: TerminalReference }) {
  return inboxTerminalKey(reference);
}

/**
 * Marks an entry as read when opened (still opens if marking fails; retries next open). The entry may reside on
 * another computer (SIGO-112), so the link targets that computer's workbench for in-app router navigation.
 */
function useReadOnOpen() {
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

interface CurrentInboxItem {
  reference: TerminalReference;
  peek?: true;
}

function currentMarker(current: CurrentInboxItem | undefined, reference: TerminalReference) {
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

const EMPTY_BOT_TASKS: readonly BotTaskInboxEntry[] = [];

function GroupList({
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

/** Cmd+J opens the next terminal needing attention and focuses its pane or Peek. */
function useNextAttention(
  sections: InboxSection[],
  sidebarCollapsed: boolean,
  reveal: (folded: boolean) => void,
) {
  const open = useOpenWorkbenchTerminal();
  const peek = useTerminalPeek();
  const readOnOpen = useReadOnOpen();
  const focused = useFocusedTerminal();
  const next = nextAttention(sections, peek?.active ?? focused);
  // Consume the keystroke only when a next entry is found.
  useShortcut(
    "next-attention",
    () => {
      if (!next) return false;
      // Also expand if the target is inside the collapsed "Done / Idle" section (e.g. a helper nested there).
      const visible = sections
        .slice(0, 2)
        .some(({ rows }) =>
          rows.some((row) => row.entry === next || row.helpers.some((helper) => helper === next)),
        );
      if (!sidebarCollapsed) reveal(!visible);
      void open(next.reference, () => readOnOpen(next));
    },
    {
      available: !!next,
      ...(next
        ? { target: entryKey(next), targetLabel: next.title }
        : { unavailableReason: "No other terminals need you" }),
    },
  );
}

/** Badge after the Inbox section heading: count of entries needing attention (excluding muted entries). */
export function InboxBadge({
  state,
  botTasks = EMPTY_BOT_TASKS,
  workspaceItems = EMPTY_WORKSPACE_INBOX_ITEMS,
}: {
  state: InboxState;
  botTasks?: readonly BotTaskInboxEntry[];
  workspaceItems?: readonly WorkspaceInboxItem[];
}) {
  // Uses the same count definition as the Pane's "N more waiting" indicator (pane-status.ts), plus Bot and Workspace Needs you items.
  const botAttentionCount = botTasks.filter((task) => task.inboxGroup === "attention").length;
  const count =
    waitingEntries(state.inbox?.entries ?? []).length +
    botAttentionCount +
    workspaceItems.length +
    (state.inbox?.approvals?.filter(({ state }) => state === "pending").length ?? 0);
  if (count === 0) return null;
  return (
    <span
      aria-label={count === 1 ? "1 item needs you" : `${count} items need you`}
      className="ml-0.5 inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-capsule bg-status-attention px-1.25 text-caption leading-4.5 font-bold text-fg-on-accent"
    >
      {count}
    </span>
  );
}

export function InboxPanel({
  state,
  botTasks = EMPTY_BOT_TASKS,
  workspaceInbox,
  sidebarCollapsed,
  spaceNames,
  onReveal,
}: {
  state: InboxState;
  /** Active BotTask rows projected into Inbox (Decision 0049). */
  botTasks?: readonly BotTaskInboxEntry[];
  /** Account-level Workspace Inbox items (`Needs you`) and unread informational notifications (`Done`). */
  workspaceInbox?: AccountWorkspaceInboxState;
  sidebarCollapsed: boolean;
  /** Terminal -> Space name (F4); Inbox row subtitles prioritize Space name. */
  spaceNames: ReadonlyMap<string, string>;
  /** Reveals the Inbox section when Cmd+J jumps to an entry. */
  onReveal: () => void;
}) {
  const client = useWorkbench();
  const { markTaskRead } = useBotInboxActions();
  const focused = useFocusedTerminal();
  const peeked = useTerminalPeek()?.active;
  const selected: CurrentInboxItem | undefined = peeked
    ? { reference: peeked, peek: true }
    : focused && { reference: focused };
  const { inbox, connection, disconnected } = state;
  const approvals = inbox?.approvals ?? [];
  const openInbox = useInboxNavigation();
  const readOnOpen = useReadOnOpen();
  function onOpen(event: MouseEvent, entry: InboxEntry) {
    void openInbox(event, entry.reference, () => readOnOpen(entry));
  }
  function onOpenBotTask(entry: BotTaskInboxEntry) {
    if (entry.status === "done" && entry.unread) {
      markTaskRead.mutate({
        environmentId: entry.environmentId,
        botId: entry.botId,
        taskId: entry.taskId,
      });
    }
  }
  const workspaceApi = workspaceInbox?.api;
  const workspaceItems = workspaceApi
    ? (workspaceInbox?.items ?? EMPTY_WORKSPACE_INBOX_ITEMS)
    : EMPTY_WORKSPACE_INBOX_ITEMS;
  const workspaceNotifications = workspaceApi
    ? (workspaceInbox?.notifications ?? EMPTY_ACCOUNT_NOTIFICATIONS)
    : EMPTY_ACCOUNT_NOTIFICATIONS;
  const hasWorkspaceInbox = workspaceItems.length > 0 || workspaceNotifications.length > 0;
  const hasInboxItems =
    !sidebarCollapsed &&
    ((!inbox?.fallback && (inbox?.entries.length ?? 0) > 0) ||
      botTasks.length > 0 ||
      approvals.length > 0 ||
      hasWorkspaceInbox);
  const now = useNow(hasInboxItems);
  const [closed, setClosed] = useState<ReadonlySet<InboxGroup | "snoozed">>(
    () => new Set(["snoozed"]),
  );
  function toggle(group: InboxGroup | "snoozed") {
    setClosed((previous) => {
      const next = new Set(previous);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  }
  const [markFailed, setMarkFailed] = useState(false);
  function onMark(entry: InboxEntry, action: InboxMarkAction) {
    setMarkFailed(false);
    applyMark(client, entry, action, () => setMarkFailed(true));
  }
  const { entries, snoozed } = partitionSnoozed(inbox?.entries ?? []);
  const sections = arrangeInbox(entries);
  useNextAttention(sections, sidebarCollapsed, (folded) => {
    onReveal();
    setClosed((previous) => {
      const next = new Set(previous);
      next.delete("attention");
      if (folded) {
        next.delete("done");
        next.delete("idle");
      }
      return next;
    });
  });
  const later: InboxSection | undefined = snoozed.length
    ? { group: "attention", rows: snoozed.map((entry) => ({ entry, helpers: [] })) }
    : undefined;

  return (
    <>
      {markFailed && (
        <p role="alert" className="m-0 px-2 text-body-sm text-danger">
          Could not save mark. Please try again.
        </p>
      )}
      {connection && (
        <p
          role="status"
          data-slot="inbox-connection"
          className="m-0 px-2 text-body-sm text-fg-subtle"
        >
          {connection === "update-required" ? "Update this computer" : "Reconnecting..."}
        </p>
      )}
      {!inbox && !disconnected && botTasks.length === 0 && !hasWorkspaceInbox && (
        <p aria-live="polite" className="m-0 px-2 text-body-sm text-fg-subtle">
          Loading Inbox…
        </p>
      )}
      {inbox &&
        !inbox.fallback &&
        botTasks.length === 0 &&
        !hasWorkspaceInbox &&
        approvals.length === 0 &&
        sections.every(({ rows }) => rows.length === 0) &&
        !later && (
          <p role="status" className="m-0 px-2 text-body-sm text-fg-subtle">
            No agents shown in Spaces.
          </p>
        )}
      {sections.map((section) => {
        const groupBotRows = botTasks.filter((task) => task.inboxGroup === section.group);
        const leadingCount =
          section.group === "attention"
            ? workspaceItems.length + approvals.length
            : section.group === "done"
              ? workspaceNotifications.length
              : 0;
        const leadingRows =
          section.group === "attention" ? (
            <>
              {approvals.map((approval) => (
                <OperationApprovalCard
                  key={approval.id}
                  approval={approval}
                  onDecision={(decision) => decideOperationApproval(client, approval, decision)}
                />
              ))}
              {workspaceApi && workspaceItems.length > 0 && (
                <WorkspaceInboxNeedsYouRows api={workspaceApi} items={workspaceItems} now={now} />
              )}
            </>
          ) : workspaceApi && section.group === "done" && workspaceNotifications.length > 0 ? (
            <WorkspaceInboxDoneRows
              api={workspaceApi}
              notifications={workspaceNotifications}
              now={now}
            />
          ) : undefined;
        if (section.rows.length === 0 && groupBotRows.length === 0 && leadingCount === 0) {
          return null;
        }
        return (
          <GroupList
            key={section.group}
            section={section}
            botRows={groupBotRows}
            leadingRows={leadingRows}
            leadingCount={leadingCount}
            open={!closed.has(section.group)}
            onToggle={() => toggle(section.group)}
            current={selected}
            now={now}
            onMark={onMark}
            onOpen={onOpen}
            onOpenBotTask={onOpenBotTask}
            spaceNames={spaceNames}
          />
        );
      })}
      {inbox?.fallback && botTasks.length === 0 && (
        <Fallback terminals={inbox.fallback} current={selected} />
      )}
      {later && (
        <GroupList
          section={later}
          label="Snoozed"
          open={!closed.has("snoozed")}
          onToggle={() => toggle("snoozed")}
          current={selected}
          now={now}
          onMark={onMark}
          onOpen={onOpen}
          spaceNames={spaceNames}
        />
      )}
    </>
  );
}

function Fallback({
  terminals,
  current,
}: {
  terminals: { reference: TerminalReference; title: string }[];
  current: CurrentInboxItem | undefined;
}) {
  const openTerminal = useInboxNavigation();
  return (
    <section aria-label="Fallback notice" className="flex flex-col gap-1 px-2">
      <p className="m-0 text-label text-fg-muted">
        No terminals on this computer have reported agent status yet. You can open a terminal below
        directly.
      </p>
      {terminals.map(({ reference, title }) => (
        <Link
          key={entryKey({ reference })}
          {...terminalLink(reference)}
          onClick={(event) => void openTerminal(event, reference)}
          aria-current={currentMarker(current, reference)}
          data-inbox-entry={inboxTerminalKey(reference)}
          className="flex h-7.5 min-w-0 items-center gap-2 rounded-row px-2 text-body text-fg no-underline hover:bg-fill-hover aria-[current]:bg-fill-selected"
        >
          <AgentMark agent={null} fallback="shell" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{title}</span>
        </Link>
      ))}
    </section>
  );
}
