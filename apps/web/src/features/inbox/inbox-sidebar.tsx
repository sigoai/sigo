import type { BotTaskInboxEntry } from "@sigo/bots/contract";
import {
  arrangeInbox,
  nextAttention,
  partitionSnoozed,
  type ExtendedInboxMarkAction,
  type InboxEntry,
  type InboxGroup,
  type InboxSection,
  type TerminalReference,
} from "@sigo/terminals/contract";
import type { WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { Link } from "@tanstack/react-router";
import { useState, type MouseEvent } from "react";

import { AgentMark } from "../../ui/index.ts";
import { OperationApprovalCard } from "../../ui/operation-approval-card.tsx";
import { useBotInboxActions } from "../bots/bots-api.ts";
import {
  EMPTY_EXPLAINER_FOLLOW_UP_INBOX,
  InboxExplainerFollowUpDoneRows,
  InboxExplainerFollowUpNeedsYouRows,
} from "../explainers/explainer-follow-up-inbox.tsx";
import {
  ExplainerPublicationConsentInboxRow,
  useExplainerPublicationConsent,
} from "../explainers/explainer-publication-consent.tsx";
import {
  InboxExplainerPublicRequests,
  WorkspaceOrDeleteRequest,
} from "../explainers/explainer-request-card.tsx";
import { useOwnerExplainers } from "../explainers/owner-explainers.tsx";
import { terminalLink } from "../terminals/terminal-links.ts";
import { useFocusedTerminal } from "../workbench/focused-terminal.ts";
import { waitingEntries } from "../workbench/pane-status.ts";
import { useTerminalPeek } from "../workbench/peek/terminal-peek-context.ts";
import { useShortcut } from "../workbench/shortcuts.ts";
import { useNow } from "../workbench/use-now.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { decideOperationApproval, type InboxState } from "./inbox-api.ts";
import { InboxConnection } from "./inbox-connection.tsx";
import { applyMark } from "./inbox-entry-menu.tsx";
import {
  currentMarker,
  EMPTY_BOT_TASKS,
  entryKey,
  GroupList,
  useReadOnOpen,
  type CurrentInboxItem,
} from "./inbox-sidebar-rows.tsx";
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
  const focusedRef = focused && {
    environmentId: focused.environmentId,
    coreId: focused.coreId,
    terminalId: focused.address,
  };
  const next = nextAttention(sections, peek?.active ?? focusedRef);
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
  const ownerExplainers = useOwnerExplainers();
  const requestCount = ownerExplainers?.replica?.publicRequests.length ?? 0;
  const followUpNeedsYouCount =
    ownerExplainers?.replica?.followUpInbox.filter(({ status }) => status === "needs-you").length ??
    0;
  const workbench = useWorkbench();
  const publishConsent = useExplainerPublicationConsent(workbench.client);
  const botAttentionCount = botTasks.filter((task) => task.inboxGroup === "attention").length;
  const count =
    waitingEntries(state.inbox?.entries ?? []).length +
    botAttentionCount +
    requestCount +
    followUpNeedsYouCount +
    workspaceItems.length +
    Number(publishConsent !== undefined) +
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
  const ownerExplainers = useOwnerExplainers();
  const requestCount = ownerExplainers?.replica?.publicRequests.length ?? 0;
  const followUpInbox = ownerExplainers?.replica?.followUpInbox ?? EMPTY_EXPLAINER_FOLLOW_UP_INBOX;
  const followUpNeedsYou = followUpInbox.filter(({ status }) => status === "needs-you");
  const followUpDone = followUpInbox.filter(({ status }) => status === "answered");
  const hasFollowUpInbox = followUpNeedsYou.length > 0 || followUpDone.length > 0;
  const { markTaskRead } = useBotInboxActions();
  const focused = useFocusedTerminal();
  const peeked = useTerminalPeek()?.active;
  const selected: CurrentInboxItem | undefined = peeked
    ? { reference: peeked, peek: true }
    : focused && {
        reference: {
          environmentId: focused.environmentId,
          coreId: focused.coreId,
          terminalId: focused.address,
        },
      };
  const { inbox, connection, disconnected } = state;
  const approvals = inbox?.approvals ?? [];
  const publishConsent = useExplainerPublicationConsent(client.client);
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
      requestCount > 0 ||
      hasFollowUpInbox ||
      publishConsent !== undefined ||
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
  function onMark(entry: InboxEntry, action: ExtendedInboxMarkAction) {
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
      <InboxConnection {...(connection && { connection })} />
      {!inbox &&
        !disconnected &&
        botTasks.length === 0 &&
        !hasWorkspaceInbox &&
        !publishConsent &&
        !hasFollowUpInbox &&
        requestCount === 0 && (
          <p aria-live="polite" className="m-0 px-2 text-body-sm text-fg-subtle">
            Loading Inbox…
          </p>
        )}
      {inbox &&
        !inbox.fallback &&
        botTasks.length === 0 &&
        !hasWorkspaceInbox &&
        !hasFollowUpInbox &&
        approvals.length === 0 &&
        requestCount === 0 &&
        !publishConsent &&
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
            ? workspaceItems.length +
              approvals.length +
              requestCount +
              followUpNeedsYou.length +
              Number(publishConsent !== undefined)
            : section.group === "done"
              ? workspaceNotifications.length + followUpDone.length
              : 0;
        const leadingRows =
          section.group === "attention" ? (
            <>
              {publishConsent && (
                <ExplainerPublicationConsentInboxRow
                  key={publishConsent.id}
                  client={client.client}
                  pending={publishConsent}
                />
              )}
              <InboxExplainerPublicRequests />
              {followUpNeedsYou.length > 0 && (
                <InboxExplainerFollowUpNeedsYouRows items={followUpNeedsYou} now={now} />
              )}
              {approvals.map((approval) =>
                approval.explainer && approval.state === "pending" ? (
                  <WorkspaceOrDeleteRequest key={approval.id} approval={approval} />
                ) : (
                  <OperationApprovalCard
                    key={approval.id}
                    approval={approval}
                    onDecision={(decision) => decideOperationApproval(client, approval, decision)}
                  />
                ),
              )}
              {workspaceApi && workspaceItems.length > 0 && (
                <WorkspaceInboxNeedsYouRows api={workspaceApi} items={workspaceItems} now={now} />
              )}
            </>
          ) : section.group === "done" &&
            (followUpDone.length > 0 || (workspaceApi && workspaceNotifications.length > 0)) ? (
            <>
              {followUpDone.length > 0 && (
                <InboxExplainerFollowUpDoneRows items={followUpDone} now={now} />
              )}
              {workspaceApi && workspaceNotifications.length > 0 && (
                <WorkspaceInboxDoneRows
                  api={workspaceApi}
                  notifications={workspaceNotifications}
                  now={now}
                />
              )}
            </>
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
