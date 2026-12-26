import type { BotDecisionAnswer, BotTaskInboxEntry } from "@sigo/bots/contract";
import { useStore } from "@sigo/state/react";
import type {
  InboxEntry,
  InboxMarkAction,
  InboxRequest,
  TerminalReference,
} from "@sigo/terminals/contract";
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { useState, type ReactNode } from "react";
import { ScrollView } from "react-native";

import { NoComputerGuide } from "../account/no-computer-guide.tsx";
import type { SelectedBotRef } from "../bots/bots-list-screen.tsx";
import type { WaitingLocalTask } from "../bots/use-account-bots.ts";
import { DevRelayTiming } from "../environment/relay-timing.tsx";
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
  useSheetWith,
} from "../ui/index.ts";
import type { AccountInboxFeed, ComputerInbox } from "./account-inbox-feed.ts";
import { ComputerUnreachable } from "./computer-unreachable.tsx";
import { EntryMenu, type EntryMenuChoice } from "./entry-menu.tsx";
import { BotInboxSections } from "./inbox-bot-rows.tsx";
import { Degraded } from "./inbox-degraded.tsx";
import { inboxFilterStore, selectInboxFilter as setFilter } from "./inbox-filter-store.ts";
import { HandoffCard } from "./inbox-handoff.tsx";
import { InboxFilterChips, inboxPageHeader } from "./inbox-header.tsx";
import { InboxLocalTasks } from "./inbox-local-tasks.tsx";
import { InboxPushRegistration } from "./inbox-push-registration.tsx";
import type { RowContext } from "./inbox-rows.tsx";
import { InboxSections } from "./inbox-sections.tsx";
import { accountInboxView, connectionMessage, effectiveFilter } from "./inbox-view.ts";
import { inboxVisibility } from "./inbox-visibility.ts";
import type { WorkspaceInboxHandlers } from "./inbox-workspace-rows.tsx";
import { QuickReply } from "./quick-reply.tsx";
import { useInboxActions } from "./use-inbox-actions.ts";
import { useInboxVerificationState } from "./use-inbox-verification-state.ts";
import type { InboxVerification } from "./use-inbox-verification.ts";

export { useVerification, type InboxVerification } from "./use-inbox-verification.ts";

// Mobile Inbox tab (IOSInbox / AndroidInbox): online entries merge by agent state, offline entries show pre-disconnect state grouped by computer;
// the pinned native bar (phone tab, or the iPad sidebar column bar, decision 0126) filters by computer. Tapping a notification or blocked entry first verifies with that computer that the request is still active before opening the terminal.
// Read and snooze marks live on each computer (Inbox marks) and stay consistent across Trusted devices; this view sends marks and receives updates over the Inbox stream.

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
  onShowInComputers: () => void;
}

const EMPTY_LOCAL_TASKS: readonly WaitingLocalTask[] = [];
const EMPTY_BOT_TASKS: readonly BotTaskInboxEntry[] = [];
const EMPTY_WORKSPACE_ITEMS: readonly WorkspaceInboxItem[] = [];
const EMPTY_WORKSPACE_NOTIFICATIONS: readonly AccountNotification[] = [];

import type { InboxComputersState } from "./inbox-visibility.ts";
import { useNow } from "./use-now.ts";

export type { InboxComputersState } from "./inbox-visibility.ts";

export function InboxScreen({
  service,
  inboxes,
  feed,
  live,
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
  localTasks = EMPTY_LOCAL_TASKS,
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
  /** The list is on the screen, with the app in the foreground. */
  live: boolean;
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
  /** Quick reply menu "Show in Space": switch to Computers and open this computer. */
  showInSpaces: (computer: { id: string; name: string }) => void;
  /** Top-right gear button. */
  onSettings: () => void;
  /** Bot tasks projected into Inbox across connected computers (SIGO-378). */
  botTasks?: readonly BotTaskInboxEntry[] | undefined;
  /** Local Tasks that wait for their owner (SIGO-1328). */
  localTasks?: readonly WaitingLocalTask[] | undefined;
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
  const [markFailed, setMarkFailed] = useState(false);
  const now = useNow();
  const menu = useSheetWith<InboxEntry, EntryMenuChoice>();
  const { verification, replying, setReplying } = useInboxVerificationState({
    service,
    inboxes,
    feed,
    initialVerification,
    openTerminal,
  });

  const filter = effectiveFilter(chosen, inboxes);
  const view = accountInboxView(inboxes, filter);
  const timingEnvironment =
    filter.kind === "computer"
      ? filter.id
      : inboxes.length === 1
        ? inboxes[0]?.computer.id
        : undefined;
  const { handoff } = view;
  const isShown = (environmentId: string) =>
    filter.kind !== "computer" || environmentId === filter.id;
  const filteredBotTasks = botTasks.filter(({ environmentId }) => isShown(environmentId));
  const filteredLocalTasks = localTasks.filter(({ task }) => isShown(task.environmentId));
  const botAttentionCount = filteredBotTasks.filter(
    (entry) => entry.inboxGroup === "attention" && entry.pendingCard !== undefined,
  ).length;
  const visibleWorkspaceItems = filter.kind === "all" ? workspaceItems : EMPTY_WORKSPACE_ITEMS;
  const visibleWorkspaceNotifications =
    filter.kind === "all" ? workspaceNotifications : EMPTY_WORKSPACE_NOTIFICATIONS;
  const approvals = inboxes.flatMap(({ computer, inbox, connected }) =>
    connected && isShown(computer.id) ? (inbox?.approvals ?? []) : [],
  );
  const totalAttentionCount =
    view.attention +
    botAttentionCount +
    approvals.filter(({ state }) => state === "pending").length;
  const entries =
    view.sections.reduce((count, { rows }) => count + rows.length, 0) +
    view.snoozed.length +
    filteredBotTasks.length +
    filteredLocalTasks.length +
    visibleWorkspaceItems.length +
    visibleWorkspaceNotifications.length +
    approvals.length;
  const hasEntries = entries > 0 || view.offline.length > 0;
  const { isConnected, decide, mark, open, openDirect, quickReply, placeOf } = useInboxActions({
    service,
    feed,
    inboxes,
    verification,
    openTerminal,
    showInSpaces,
    onInlineReply,
    computers: view.computers,
    setReplying,
    setMarkFailed,
  });

  const context: RowContext = {
    service,
    computers: view.computers,
    now,
    disabled: verification.verifying,
    sidebar,
    selected,
    live,
    onOpen: open,
    onOpenTerminal: openDirect,
    onMark: mark,
    onQuickReply: quickReply,
    onMenu: (entry) => void menu.present(entry),
  };
  const showEntryInSpaces = ({ reference: { environmentId } }: InboxEntry) =>
    showInSpaces({ id: environmentId, name: view.computers.get(environmentId)?.name ?? "" });
  const replyComputer = replying && view.computers.get(replying.entry.reference.environmentId);
  const { computersFailed, waiting, showEmpty, accountName, onConfirmDevice, showNoComputerGuide } =
    inboxVisibility({
      computersState,
      inboxes,
      hasEntries,
      degradedCount: view.degraded.length,
      loading: view.loading,
      refusedCount: view.refused.length,
      unreachableCount: view.unreachable.length,
    });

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
        {onOpenBot && (
          <InboxLocalTasks
            service={service}
            waiting={filteredLocalTasks}
            now={now}
            onOpenBot={onOpenBot}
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
          {showNoComputerGuide && accountName !== undefined && onConfirmDevice !== undefined && (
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
          onShowInComputers={() => showEntryInSpaces(replying.entry)}
        />
      )}
      <EntryMenu
        controller={menu.controller}
        entry={menu.subject}
        onMark={mark}
        onShowInComputers={showEntryInSpaces}
      />
    </>
  );
  if (sidebar) return content;
  return <PageStack header={header}>{content}</PageStack>;
}
