import type { BotDecisionAnswer, BotTaskInboxEntry } from "@sigo/bots/contract";
import { useStore } from "@sigo/state/react";
import type {
  InboxEntry,
  InboxMarkAction,
  InboxRequest,
  OperationApproval,
  OperationApprovalDecision,
  TerminalReference,
} from "@sigo/terminals/contract";
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { useEffect, useState, type ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { NoComputerGuide } from "../account/no-computer-guide.tsx";
import type { SelectedBotRef } from "../bots/bots-list-screen.tsx";
import { decideOperationApproval, markInboxEntry } from "../environment-api.ts";
import { DevRelayTiming } from "../environment/relay-timing.tsx";
import { relayConnectionFor } from "../environment/relay.ts";
import { usePageHeader } from "../page-header/page-header-slot.tsx";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import {
  Button,
  Callout,
  EmptyState,
  Inset,
  SkeletonList,
  useHomeTabBottomInset,
} from "../ui/index.ts";
import type { AccountInboxFeed, ComputerInbox } from "./account-inbox-feed.ts";
import { ComputerUnreachable } from "./computer-unreachable.tsx";
import { BotInboxSections } from "./inbox-bot-rows.tsx";
import { inboxFilterStore } from "./inbox-filter-store.ts";
import { HandoffCard } from "./inbox-handoff.tsx";
import { InboxFilterChips, inboxPageHeader } from "./inbox-header.tsx";
import { InboxPushRegistration } from "./inbox-push-registration.tsx";
import type { RowContext } from "./inbox-rows.tsx";
import { InboxSections } from "./inbox-sections.tsx";
import {
  accountInboxView,
  connectionMessage,
  effectiveFilter,
  inboxEntryForReference,
  inboxFallbackForReference,
  terminalPlace,
  type ComputerFilter,
  type DegradedComputer,
} from "./inbox-view.ts";
import type { WorkspaceInboxHandlers } from "./inbox-workspace-rows.tsx";
import { QuickReply } from "./quick-reply.tsx";
import { useVerification, type InboxVerification } from "./use-inbox-verification.ts";

export { useVerification, type InboxVerification } from "./use-inbox-verification.ts";

// Mobile Inbox tab (IOSInbox / AndroidInbox): online entries merge by agent state, offline entries show pre-disconnect state grouped by computer;
// the pinned native bar (phone tab, or the iPad sidebar column bar, decision 0126) filters by computer. Tapping a notification or blocked entry first verifies with that computer that the request is still active before opening the terminal.
// Read and snooze marks live on each computer (Inbox marks) and stay consistent across Trusted devices; this view sends marks and receives updates over the Inbox stream.

/** Chooses the Inbox Computer filter (kept across narrow <-> split remounts). */
function setFilter(next: ComputerFilter) {
  inboxFilterStore.setState(next, true);
}

function sameTerminal(a: TerminalReference, b: TerminalReference) {
  return a.environmentId === b.environmentId && a.coreId === b.coreId && a.address === b.address;
}

/**
 * Quick reply opened inline in the right pane on wide windows (iPad split): Inbox hands off the entry, request, and menu actions,
 * and the right pane renders the same Quick reply flow (verification, Stale request panel, and takeover confirmation) without a modal sheet.
 */
export interface InlineQuickReply {
  feed: AccountInboxFeed;
  entry: InboxEntry;
  request: InboxRequest;
  computerName: string;
  onMark: (action: InboxMarkAction) => void;
  onShowInSpaces: () => void;
}

/** Current timestamp ticking every 30s for wait durations in Inbox and Quick reply. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const EMPTY_BOT_TASKS: readonly BotTaskInboxEntry[] = [];
const EMPTY_WORKSPACE_ITEMS: readonly WorkspaceInboxItem[] = [];
const EMPTY_WORKSPACE_NOTIFICATIONS: readonly AccountNotification[] = [];

/** Account computer list loading and onboarding state for InboxScreen. */
export interface InboxComputersState {
  /** False while the account computer list is still loading so the zero-computer guide does not flash. */
  loaded: boolean;
  /** True when `/v1/account/environments` failed to load (excluding session expiry). */
  failed: boolean;
  /** Refetch the account computer list. */
  onRetry: () => void;
  /** Signed-in account name shown in the zero-computer guide. */
  accountName?: string | undefined;
  /** Confirm the `sigo login` device code on this phone from the zero-computer guide. */
  onConfirmDevice?: (() => void) | undefined;
}

export function InboxScreen({
  service,
  inboxes,
  feed,
  computersState,
  onRetry,
  initialVerification,
  selected,
  sidebar = false,
  sidebarLeading,
  onInlineReply,
  openTerminal,
  showInSpaces,
  onSettings,
  botTasks = EMPTY_BOT_TASKS,
  mutedBotKeys,
  onOpenBot,
  onViewBotCard,
  onAnswerBotQuestion,
  onToggleMuteBot,
  onOpenQueue,
  workspaceItems = EMPTY_WORKSPACE_ITEMS,
  workspaceNotifications = EMPTY_WORKSPACE_NOTIFICATIONS,
  workspaceHandlers,
}: {
  service: URL;
  inboxes: readonly ComputerInbox[];
  feed: AccountInboxFeed;
  computersState?: InboxComputersState | undefined;
  onRetry: (environmentId: string) => void;
  initialVerification?: InboxVerification | undefined;
  /** Highlighted entry in the wide-window sidebar (terminal currently viewed in the right pane). */
  selected?: TerminalReference | undefined;
  sidebar?: boolean;
  /**
   * iPad sidebar sections shown above the Inbox (Bots). They scroll inside the Inbox ScrollView so it stays the first
   * scroll view of the column, which the native bar tracks to collapse its large title.
   */
  sidebarLeading?: ReactNode;
  /** When provided (wide windows), long-press Quick reply opens inline in the right pane instead of a modal sheet. */
  onInlineReply?: ((reply: InlineQuickReply) => void) | undefined;
  /** `title`: known terminal title when tapping an entry; `place`: actual working directory and computer name for header subtitle. */
  openTerminal: (reference: TerminalReference, title?: string, place?: TerminalPlace) => void;
  /** Quick reply menu "Show in Space": switch to Spaces and open this computer. */
  showInSpaces: (computer: { id: string; name: string }) => void;
  /** Top-right gear button. */
  onSettings: () => void;
  /** Bot tasks projected into Inbox across connected computers (SIGO-378). */
  botTasks?: readonly BotTaskInboxEntry[] | undefined;
  mutedBotKeys?: ReadonlySet<string> | undefined;
  onOpenBot?: ((ref: SelectedBotRef) => void) | undefined;
  onViewBotCard?: ((entry: BotTaskInboxEntry) => void) | undefined;
  onAnswerBotQuestion?: (
    entry: BotTaskInboxEntry,
    answer: BotDecisionAnswer,
  ) => Promise<{ ok: boolean; reason?: string; answeredBy?: string }>;
  onToggleMuteBot?: ((environmentId: string, botId: string) => void) | undefined;
  onOpenQueue?: (() => void) | undefined;
  /** Account-level Workspace invitations, Access requests, and ownership transfers (ADR-0052, IOSInbox workspaceItems=true). */
  workspaceItems?: readonly WorkspaceInboxItem[] | undefined;
  workspaceNotifications?: readonly AccountNotification[] | undefined;
  workspaceHandlers?: WorkspaceInboxHandlers | undefined;
}) {
  const tabInset = useHomeTabBottomInset();
  const platform = useMobilePlatform();
  const { scrolled, scrollProps } = usePageScrolled();
  const chosen = useStore(inboxFilterStore, (current) => current);
  /** Open Quick reply: triggered by long-pressing a Needs you entry or from a notification (entry is the current one for that terminal). */
  const [replying, setReplying] = useState<{ entry: InboxEntry; request: InboxRequest }>();
  /** Notification wants to open Quick reply; wait for that computer's Inbox to arrive before finding the entry. */
  const [pendingReply, setPendingReply] = useState(
    initialVerification?.reply ? initialVerification : undefined,
  );
  const [markFailed, setMarkFailed] = useState(false);
  const now = useNow();
  const verification = useVerification(
    service,
    initialVerification?.reply ? undefined : initialVerification,
    openVerified,
  );
  if (pendingReply?.reply) {
    const { environmentId, reply } = pendingReply;
    const computer = inboxes.find(({ computer }) => computer.id === environmentId);
    if (computer?.inbox || computer?.refused) {
      setPendingReply(undefined);
      const entry = computer.inbox?.entries.find(({ reference }) =>
        sameTerminal(reference, reply.reference),
      );
      // Terminal is gone: fall back to verification to explain why.
      if (entry) setReplying({ entry, request: reply });
      else verification.verify({ environmentId, target: { request: reply } });
    }
  }
  const filter = effectiveFilter(chosen, inboxes);
  const view = accountInboxView(inboxes, filter);
  const timingEnvironment =
    filter.kind === "computer"
      ? filter.id
      : inboxes.length === 1
        ? inboxes[0]?.computer.id
        : undefined;
  const { handoff } = view;
  const filteredBotTasks =
    filter.kind === "computer"
      ? botTasks.filter((entry) => entry.environmentId === filter.id)
      : botTasks;
  const botAttentionCount = filteredBotTasks.filter(
    (entry) => entry.inboxGroup === "attention" && entry.pendingCard !== undefined,
  ).length;
  const visibleWorkspaceItems = filter.kind === "all" ? workspaceItems : EMPTY_WORKSPACE_ITEMS;
  const visibleWorkspaceNotifications =
    filter.kind === "all" ? workspaceNotifications : EMPTY_WORKSPACE_NOTIFICATIONS;
  const approvals = inboxes.flatMap(({ computer, inbox, connected }) =>
    connected && (filter.kind !== "computer" || computer.id === filter.id)
      ? (inbox?.approvals ?? [])
      : [],
  );
  const totalAttentionCount =
    view.attention +
    botAttentionCount +
    approvals.filter(({ state }) => state === "pending").length;
  const entries =
    view.sections.reduce((count, { rows }) => count + rows.length, 0) +
    view.snoozed.length +
    filteredBotTasks.length +
    visibleWorkspaceItems.length +
    visibleWorkspaceNotifications.length +
    approvals.length;
  const hasEntries = entries > 0 || view.offline.length > 0;
  function isConnected(reference: TerminalReference): boolean {
    return !!feed.connectionToken(reference.environmentId);
  }

  function decide(approval: OperationApproval, decision: OperationApprovalDecision) {
    const environmentId = approval.terminal.environmentId;
    const token = feed.connectionToken(environmentId);
    return decideOperationApproval(
      relayConnectionFor(service, environmentId),
      approval.id,
      decision,
      () => !!token && feed.connectionToken(environmentId) === token,
    );
  }

  /** Send a mark once; show a notice on failure without optimistically mutating local style (the computer is source of truth). */
  function mark(entry: InboxEntry, action: InboxMarkAction, quiet = false) {
    const token = feed.connectionToken(entry.reference.environmentId);
    if (!token) return;
    setMarkFailed(false);
    markInboxEntry(
      relayConnectionFor(service, entry.reference.environmentId),
      entry,
      action,
      AbortSignal.timeout(15_000),
      () => feed.connectionToken(entry.reference.environmentId) === token,
    ).catch(() => {
      if (!quiet) setMarkFailed(true);
    });
  }

  /** Terminal subtitle uses only actual folder basename and computer name; if cwd is missing, the header falls back to address · core. */
  function placeOf(entry: InboxEntry) {
    const computer = inboxes.find(
      ({ computer: candidate }) => candidate.id === entry.reference.environmentId,
    )?.computer;
    return terminalPlace(entry, computer?.name);
  }

  /** After verification returns only a terminal reference, look up the Inbox entry to restore title and cwd; fall back to address if not found. */
  function openVerified(reference: TerminalReference) {
    const snapshot = feed.snapshot();
    const status = snapshot.find(({ computer }) => computer.id === reference.environmentId);
    // Before initial subscription settles, standalone verification may still open the terminal; if known offline, refused, or failed, stay in Inbox.
    if (status && (!status.computer.online || status.refused || status.failure)) return;
    const entry = inboxEntryForReference(snapshot, reference);
    if (entry) return openTerminal(entry.reference, entry.title, placeOf(entry));
    const fallback = inboxFallbackForReference(snapshot, reference);
    if (fallback) return openTerminal(fallback.reference, fallback.title);
    openTerminal(reference);
  }

  function open(entry: InboxEntry) {
    if (!isConnected(entry.reference)) return;
    // Mark read on tap; if saving fails, still open the terminal and retry on next tap.
    if (!entry.mark.read && entry.group !== "done") mark(entry, "read", true);
    if (entry.state !== "blocked") {
      // User switched to another terminal: cancel in-flight verification so a late result cannot hijack navigation (SIGO-202 A5).
      verification.cancel();
      return openTerminal(entry.reference, entry.title, placeOf(entry));
    }
    verification.verify({
      environmentId: entry.reference.environmentId,
      target: entry.request ? { request: entry.request } : { terminal: entry.reference },
    });
  }

  function openDirect(entry: InboxEntry) {
    if (!isConnected(entry.reference)) return;
    verification.cancel();
    openTerminal(entry.reference, entry.title, placeOf(entry));
  }

  function quickReply(entry: InboxEntry) {
    if (!entry.request || !isConnected(entry.reference)) return;
    verification.cancel();
    if (!onInlineReply) return setReplying({ entry, request: entry.request });
    const computer = view.computers.get(entry.reference.environmentId);
    onInlineReply({
      feed,
      entry,
      request: entry.request,
      computerName: computer?.name ?? "",
      onMark: (action) => mark(entry, action),
      onShowInSpaces: () =>
        showInSpaces({ id: entry.reference.environmentId, name: computer?.name ?? "" }),
    });
  }

  function showEntryInSpaces(entry: InboxEntry) {
    verification.cancel();
    const computer = view.computers.get(entry.reference.environmentId);
    showInSpaces({ id: entry.reference.environmentId, name: computer?.name ?? "" });
  }

  const context: RowContext = {
    service,
    computers: view.computers,
    now,
    disabled: verification.verifying,
    sidebar,
    selected,
    connectionToken: (reference) => feed.connectionToken(reference.environmentId),
    onOpen: open,
    onOpenTerminal: openDirect,
    onMark: mark,
    onQuickReply: quickReply,
    onShowInSpaces: showEntryInSpaces,
  };
  const replyComputer = replying && view.computers.get(replying.entry.reference.environmentId);
  const computersLoaded = computersState?.loaded ?? true;
  const computersFailed =
    Boolean(computersState?.failed) && !computersLoaded && inboxes.length === 0;
  const loadingComputers = !computersLoaded && !computersFailed && inboxes.length === 0;
  const waiting =
    loadingComputers || (!hasEntries && view.degraded.length === 0 && view.loading > 0);
  const showEmpty =
    !waiting &&
    !computersFailed &&
    !hasEntries &&
    view.degraded.length === 0 &&
    view.refused.length === 0 &&
    view.unreachable.length === 0;
  const accountName = computersState?.accountName;
  const onConfirmDevice = computersState?.onConfirmDevice;
  const showNoComputerGuide =
    showEmpty && inboxes.length === 0 && accountName !== undefined && onConfirmDevice !== undefined;
  const header = inboxPageHeader({
    inboxes,
    filter,
    onFilter: setFilter,
    onSettings,
    platform,
    scrolled,
  });
  // iPad sidebar: refine the column bar the shell pins over the sidebar (SIGO-663) with the same items as the phone.
  usePageHeader(sidebar ? header : undefined);
  const content = (
    <>
      <ScrollView
        {...(showNoComputerGuide && { className: "bg-surface-grouped" })}
        {...scrollProps}
        contentContainerStyle={{ paddingBottom: (sidebar ? tabInset : 0) + 24 }}
        testID="inbox-screen"
      >
        {platform === "android" && (
          <InboxFilterChips inboxes={inboxes} filter={filter} onFilter={setFilter} />
        )}
        {__DEV__ && timingEnvironment && <DevRelayTiming environmentId={timingEnvironment} />}
        {sidebar && sidebarLeading}
        {handoff && (
          <HandoffCard
            handoff={handoff.handoff}
            computerName={handoff.computer.name}
            disabled={verification.verifying}
            onOpen={() => openTerminal(handoff.handoff.reference, handoff.handoff.title)}
          />
        )}
        <Inset className="gap-3">
          {onOpenQueue && totalAttentionCount > 0 && (
            <Button
              size="small"
              variant="secondary"
              full
              testID="inbox-queue-button"
              onPress={onOpenQueue}
            >
              {`Handle one by one (${totalAttentionCount})`}
            </Button>
          )}
          {verification.notice && (
            <Callout
              tone={verification.notice.failed ? "destructive" : "accent"}
              alert={verification.notice.failed}
              testID="inbox-notice"
            >
              {verification.notice.text}
            </Callout>
          )}
          {markFailed && (
            <Callout tone="destructive" alert testID="inbox-mark-failed">
              Could not save mark. Please try again.
            </Callout>
          )}
          {verification.verifying && (
            <SkeletonList
              count={1}
              accessibilityLabel="Verifying request"
              itemClassName="h-[52px] w-full rounded-card"
            />
          )}
          {view.unreachable.map((status) => (
            <ComputerUnreachable
              key={status.computer.id}
              name={status.computer.name}
              reason={connectionMessage(status, now)}
              onRetry={() => onRetry(status.computer.id)}
              testID={`inbox-offline-${status.computer.id}`}
            />
          ))}
          {view.refused.map(({ computer, reason }) => (
            <ComputerUnreachable
              key={computer.id}
              name={computer.name}
              reason={reason}
              onRetry={() => onRetry(computer.id)}
              testID={`inbox-refused-${computer.id}`}
            />
          ))}
          {computersFailed && (
            <Callout
              tone="destructive"
              alert
              testID="inbox-computers-failed"
              {...(computersState?.onRetry && {
                action: { label: "Retry", onPress: computersState.onRetry },
              })}
            >
              Could not reach the server. Check your connection and try again.
            </Callout>
          )}
          {waiting && (
            <SkeletonList
              count={3}
              accessibilityLabel="Loading Inbox"
              itemClassName="h-[72px] w-full rounded-card"
              className="gap-3"
            />
          )}
          {view.degraded.map((degraded) => (
            <Degraded
              key={degraded.computer.id}
              degraded={degraded}
              single={inboxes.length === 1}
              disabled={verification.verifying}
              openTerminal={(reference, title) => {
                if (isConnected(reference)) openTerminal(reference, title);
              }}
            />
          ))}
          {showNoComputerGuide && (
            <NoComputerGuide name={accountName} onConfirmDevice={onConfirmDevice} />
          )}
          {showEmpty && !showNoComputerGuide && (
            <EmptyState
              icon="file-tray-outline"
              title={inboxes.length === 0 ? "No computers yet" : "Inbox is clear"}
              text={
                inboxes.length === 0
                  ? "Install Sigo on a computer and sign in with the same account to see its agents here."
                  : "Agents reporting status on your computers will appear here."
              }
              testID="inbox-none"
            />
          )}
        </Inset>
        {filteredBotTasks.length > 0 && onOpenBot && onViewBotCard && onAnswerBotQuestion && (
          <BotInboxSections
            entries={filteredBotTasks}
            handlers={{
              now,
              mutedBotKeys: mutedBotKeys ?? new Set<string>(),
              onOpenBot,
              onViewCard: onViewBotCard,
              onAnswerQuestion: onAnswerBotQuestion,
              onToggleMuteBot: onToggleMuteBot ?? (() => undefined),
            }}
          />
        )}
        <InboxSections
          view={view}
          context={context}
          approvals={approvals}
          onApprovalDecision={decide}
          workspaceItems={visibleWorkspaceItems}
          workspaceNotifications={visibleWorkspaceNotifications}
          workspaceHandlers={workspaceHandlers}
        />
        <InboxPushRegistration service={service} inboxes={inboxes} />
      </ScrollView>
      {/* Rendered outside ScrollView: a Modal inside the React tree still counts as a ScrollView child,
          and ScrollView would consume the first tap while the keyboard is up to dismiss it, blocking Quick reply buttons. */}
      {replying && (
        <QuickReply
          key={JSON.stringify(replying.request)}
          service={service}
          feed={feed}
          entry={replying.entry}
          request={replying.request}
          computerName={replyComputer?.name ?? ""}
          now={now}
          onClose={() => setReplying(undefined)}
          onOpenTerminal={() => {
            setReplying(undefined);
            openTerminal(replying.entry.reference, replying.entry.title, placeOf(replying.entry));
          }}
          onMark={(action) => mark(replying.entry, action)}
          onShowInSpaces={() =>
            showInSpaces({
              id: replying.entry.reference.environmentId,
              name: replyComputer?.name ?? "",
            })
          }
        />
      )}
    </>
  );
  if (sidebar) return content;
  return <PageStack header={header}>{content}</PageStack>;
}

function Degraded({
  degraded: { computer, terminals },
  single,
  disabled,
  openTerminal,
}: {
  degraded: DegradedComputer;
  single: boolean;
  disabled: boolean;
  openTerminal: (reference: TerminalReference, title?: string) => void;
}) {
  return (
    <View style={styles.degraded} testID={`inbox-empty-${computer.id}`}>
      <EmptyState
        icon="file-tray-outline"
        title={`No agent status reported from ${single ? "this computer" : computer.name}`}
        text={
          terminals.length
            ? "You can open any running terminal below directly."
            : "No terminals are currently running."
        }
      />
      {terminals.map(({ reference, title }) => (
        <Button
          key={reference.coreId + reference.address}
          variant="secondary"
          size="regular"
          full
          accessibilityLabel={`Open terminal ${title}`}
          disabled={disabled}
          onPress={() => openTerminal(reference, title)}
        >
          {title}
        </Button>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  degraded: { gap: 8 },
});
