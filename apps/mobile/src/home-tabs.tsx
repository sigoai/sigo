import { getProofDiff, openLivePreview, wakeLivePreview } from "@sigo/bots/client";
import type { BotDecisionAnswer, BotTaskInboxEntry } from "@sigo/bots/contract";
import { viewedTurnKey, type TerminalReference } from "@sigo/terminals/contract";
import type { AccountNotification, Workspace, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import {
  useAcceptInvitation,
  useAcceptWorkspaceTransfer,
  useApproveAccessRequest,
  useDeclineAccessRequest,
  useDeclineInvitation,
  useDeclineWorkspaceTransfer,
  useMarkNotificationRead,
  useWorkspaceInbox,
  useWorkspaces,
} from "@sigo/workspaces/headless";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { SpacesPage } from "./account/spaces-page.tsx";
import { useComputers } from "./account/use-computers.ts";
import { BotDecisionScreen } from "./bots/bot-decision-screen.tsx";
import { useBotPreferences } from "./bots/bot-preferences.ts";
import {
  BotsListScreen,
  BotsSidebarSection,
  type SelectedBotRef,
} from "./bots/bots-list-screen.tsx";
import { NewBotModal } from "./bots/new-bot-sheet.tsx";
import { useAccountBots } from "./bots/use-account-bots.ts";
import { createMobileBotTransport, markInboxEntry, replyInboxRequest } from "./environment-api.ts";
import { mobileDeviceLabel } from "./environment/device-label.ts";
import { relayConnectionFor } from "./environment/relay.ts";
import {
  InboxScreen,
  useNow,
  type InboxVerification,
  type InlineQuickReply,
} from "./inbox/inbox-screen.tsx";
import { accountInboxView, inboxEntryForReference } from "./inbox/inbox-view.ts";
import type { WorkspaceInboxHandlers } from "./inbox/inbox-workspace-rows.tsx";
import { MobileQueueScreen } from "./inbox/mobile-queue-screen.tsx";
import { useAccountInbox } from "./inbox/use-account-inbox.ts";
import { useLiveActivitySync } from "./live-activity.ts";
import { PageStack } from "./page-header/page-stack.tsx";
import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import { useAccountPushSync } from "./push-notifications.ts";
import { SettingsScreen } from "./settings/settings-screen.tsx";
import { usePushPreferenceSync } from "./settings/use-push-preference-sync.ts";
import { SidebarSearchResults } from "./split/sidebar-search-results.tsx";
import { searchSidebar } from "./split/sidebar-search.ts";
import type { TerminalPlace } from "./terminal-link.ts";
import { HomeTabBar, Icon, SearchField, type TabBarItem } from "./ui/index.ts";
import type { MobileWorkspaceJoinTarget } from "./workspaces/workspace-join-state.ts";
import { mobileWorkspacesApi } from "./workspaces/workspaces-api.ts";

// Signed-in home screen: phone screens use native bottom tabs `Inbox / Bots / Spaces` (launching on Inbox, Decision 0053).
// Wide windows (iPad split view, IPadSplit) mirror desktop: search at top, collapsible Bots section, Inbox, and docked Spaces at bottom.

export type HomeTab = "inbox" | "bots" | "spaces";

const EMPTY_WORKSPACE_ITEMS: readonly WorkspaceInboxItem[] = [];
const EMPTY_WORKSPACE_NOTIFICATIONS: readonly AccountNotification[] = [];

function tabItems(attention: number): TabBarItem<HomeTab>[] {
  return [
    {
      key: "inbox",
      label: "Inbox",
      icon: { sf: "tray.fill", md: "inbox" },
      badge: attention,
      badgeLabel: `${attention} needs you`,
    },
    {
      key: "bots",
      label: "Bots",
      icon: { sf: "circle.hexagongrid.fill", md: "hub" },
    },
    { key: "spaces", label: "Spaces", icon: { sf: "square.stack.fill", md: "view_agenda" } },
  ];
}

export function HomeTabs({
  service,
  split,
  selected,
  selectedBot,
  viewed,
  onInlineReply,
  active,
  spacesOpen,
  onSpacesOpen,
  tab,
  onTab,
  verification,
  spaces,
  spacesBack,
  openTerminal,
  openBot,
  showInSpaces,
  account,
  onOpenAccount,
  onConfirmDevice,
  onExpired,
  activeWorkspace,
  onWorkspaceJoined,
  onOpenWorkspaceJoin,
  onActiveWorkspaceRemoved,
}: {
  service: URL;
  /** Sidebar layout for wide windows (iPad split); otherwise bottom tabs on phones. */
  split: boolean;
  /** Terminal highlighted in the sidebar: the one currently viewed in the right pane. */
  selected: TerminalReference | undefined;
  /** Bot highlighted in the iPad sidebar (currently viewed in the right pane). */
  selectedBot: SelectedBotRef | undefined;
  viewed: TerminalReference | undefined;
  /** In wide windows, Quick reply opens inline in the right pane instead of a modal sheet. */
  onInlineReply: ((reply: InlineQuickReply) => void) | undefined;
  /** App is in foreground: pause all Inbox streams when backgrounded. */
  active: boolean;
  /** Whether the Spaces section is expanded in wide windows; the shell uses this to decide whether to keep polling (SIGO-195 review A9). */
  spacesOpen: boolean;
  onSpacesOpen: (open: boolean) => void;
  tab: HomeTab;
  onTab: (tab: HomeTab) => void;
  /** Request carried by tapping a push notification; verified upon entering Inbox. */
  verification: InboxVerification | undefined;
  spaces: ReactNode;
  /** Phone Spaces in-tab back (e.g. `My computers` from an opened computer), shown in the native bar (SIGO-660). */
  spacesBack?: { title: string; onPress: () => void } | undefined;
  /** `title`: known terminal title when opened from sidebar; `place`: working directory and computer name for the right-pane subtitle. */
  openTerminal: (reference: TerminalReference, title?: string, place?: TerminalPlace) => void;
  /** Open a Bot conversation (full-screen on phone, right pane on iPad). */
  openBot: (ref: SelectedBotRef, environmentName: string, online: boolean) => void;
  /** Switch to Spaces and open this computer. */
  showInSpaces: (computer: { id: string; name: string }) => void;
  /** Account shown in the Settings account section. */
  account: { name: string; email: string };
  /** Settings account row: switch to "My computers" in Spaces (account screen). */
  onOpenAccount: () => void;
  /** Confirm the `sigo login` device code on this phone from the zero-computer guide. */
  onConfirmDevice: () => void;
  onExpired: () => void;
  /** Currently active Workspace in this mobile session; triggers removed state when access is revoked. */
  activeWorkspace?: { readonly id: string; readonly name: string } | undefined;
  onWorkspaceJoined?: ((workspace: Workspace) => void) | undefined;
  onOpenWorkspaceJoin?: ((target: MobileWorkspaceJoinTarget) => void) | undefined;
  onActiveWorkspaceRemoved?: ((workspaceName: string) => void) | undefined;
}) {
  const {
    computers,
    readAt,
    failed: computersFailed,
    retry: refreshComputers,
  } = useComputers(service, onExpired);
  useLiveActivitySync(service);
  useAccountPushSync(service);
  const { feed, inboxes, retry } = useAccountInbox(service, computers?.environments, active);
  const accountBots = useAccountBots(service, computers?.environments, active);
  const workspacesApi = mobileWorkspacesApi(service);
  const workspaceInbox = useWorkspaceInbox(workspacesApi, { enabled: active });
  const workspacesQuery = useWorkspaces(workspacesApi);
  const acceptInvitation = useAcceptInvitation(workspacesApi);
  const declineInvitation = useDeclineInvitation(workspacesApi);
  const approveAccessRequest = useApproveAccessRequest(workspacesApi);
  const declineAccessRequest = useDeclineAccessRequest(workspacesApi);
  const acceptTransfer = useAcceptWorkspaceTransfer(workspacesApi);
  const declineTransfer = useDeclineWorkspaceTransfer(workspacesApi);
  const markNotificationRead = useMarkNotificationRead(workspacesApi);
  const workspaceItems = workspaceInbox.data?.items ?? EMPTY_WORKSPACE_ITEMS;
  const workspaceNotifications =
    workspaceInbox.data?.notifications ?? EMPTY_WORKSPACE_NOTIFICATIONS;

  // Detect removal while a Workspace is active on iOS: switch immediately to IOSWorkspaceJoin `removed` state.
  const reportWorkspaceRemoved = useEffectEvent((workspaceName: string) => {
    onActiveWorkspaceRemoved?.(workspaceName);
  });
  useEffect(() => {
    if (!activeWorkspace) return;
    const removedNotification = workspaceNotifications.find(
      (item) => item.kind === "removed_from_workspace" && item.workspace.id === activeWorkspace.id,
    );
    if (removedNotification) {
      reportWorkspaceRemoved(removedNotification.workspace.name);
      return;
    }
    if (
      workspacesQuery.data &&
      !workspacesQuery.isFetching &&
      !workspacesQuery.data.some((workspace) => workspace.id === activeWorkspace.id)
    ) {
      reportWorkspaceRemoved(activeWorkspace.name);
    }
  }, [activeWorkspace, workspaceNotifications, workspacesQuery.data, workspacesQuery.isFetching]);

  const {
    prefs: botPrefs,
    toggleMute: toggleBotMute,
    togglePin: toggleBotPin,
  } = useBotPreferences();
  const now = useNow();
  usePushPreferenceSync(service, inboxes);
  const mutedBotKeys = new Set(botPrefs.muted);
  const botAttention = accountBots.inboxTasks.filter(
    (item) =>
      item.inboxGroup === "attention" &&
      item.pendingCard !== undefined &&
      !mutedBotKeys.has(`${item.environmentId}:${item.botId}`),
  ).length;
  const attention =
    accountInboxView(inboxes, { kind: "all" }).attention + botAttention + workspaceItems.length;
  /** Settings overlays all tabs while keeping them mounted so filters and expansion state are preserved on close. */
  const [settings, setSettings] = useState(false);
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [inspectingCard, setInspectingCard] = useState<BotTaskInboxEntry | undefined>(undefined);
  const [query, setQuery] = useState("");
  const seen = useRef<string>(undefined);
  const entry = viewed && inboxEntryForReference(inboxes, viewed);
  const completion = entry?.group === "done" ? viewedTurnKey(entry) : undefined;
  const token = viewed && feed.connectionToken(viewed.environmentId);
  const confirmSeen = useEffectEvent(() => {
    if (!active || !viewed || !token || (settings && !split)) {
      seen.current = undefined;
      return;
    }
    if (!entry || completion === undefined || seen.current === completion) return;
    seen.current = completion;
    void markInboxEntry(
      relayConnectionFor(service, viewed.environmentId),
      entry,
      "read",
      AbortSignal.timeout(15_000),
      () => feed.connectionToken(viewed.environmentId) === token,
    ).catch(() => {
      if (seen.current === completion) seen.current = undefined;
    });
  });
  const terminal = viewed && JSON.stringify(viewed);
  useEffect(() => {
    seen.current = undefined;
  }, [terminal]);
  useEffect(() => {
    confirmSeen();
  }, [active, completion, settings, split, terminal, token]);
  const colors = useThemeColors();
  const searching = split && query.trim() !== "";
  const terminalAttentionEntries = inboxes.flatMap((item) =>
    item.connected && item.inbox ? item.inbox.entries : [],
  );

  function openBotWithContext(ref: SelectedBotRef) {
    const matched = accountBots.entries.find(
      (item) => item.environmentId === ref.environmentId && item.bot.id === ref.botId,
    );
    const computer = computers?.environments.find((item) => item.id === ref.environmentId);
    openBot(ref, matched?.environmentName ?? computer?.name ?? "Computer", matched?.online ?? true);
  }

  async function answerBotTaskCard(entry: BotTaskInboxEntry, answer: BotDecisionAnswer) {
    const card = entry.pendingCard;
    if (!card) return { ok: false, reason: "not_found" };
    const result = await accountBots.answerBotDecision(entry.environmentId, {
      botId: entry.botId,
      cardId: card.id,
      expectedVersion: card.version,
      answer,
      deviceLabel: mobileDeviceLabel().name,
    });
    return {
      ok: result.ok,
      ...(!result.ok && {
        reason: result.reason,
        ...(result.card?.answeredBy !== undefined && { answeredBy: result.card.answeredBy }),
      }),
    };
  }

  const workspaceHandlers: WorkspaceInboxHandlers = {
    now,
    onOpenInvitation: (item) =>
      onOpenWorkspaceJoin?.({
        kind: "invitationId",
        invitationId: item.id,
        workspaceId: item.workspace.id,
        workspaceName: item.workspace.name,
        fallback: item,
      }),
    onAcceptInvitation: async (item) => {
      const result = await acceptInvitation.mutateAsync({ invitationId: item.id });
      onWorkspaceJoined?.(result.workspace);
    },
    onDeclineInvitation: async (item) => {
      await declineInvitation.mutateAsync({ invitationId: item.id });
    },
    onApproveAccessRequest: async (item, role) => {
      await approveAccessRequest.mutateAsync({
        id: item.workspace.id,
        requestId: item.id,
        role,
      });
    },
    onDeclineAccessRequest: async (item) => {
      await declineAccessRequest.mutateAsync({
        id: item.workspace.id,
        requestId: item.id,
      });
    },
    onAcceptTransfer: async (item) => {
      const result = await acceptTransfer.mutateAsync({
        id: item.workspace.id,
        transferId: item.id,
      });
      onWorkspaceJoined?.(result.workspace);
    },
    onDeclineTransfer: async (item) => {
      await declineTransfer.mutateAsync({
        id: item.workspace.id,
        transferId: item.id,
      });
    },
    onMarkNotificationRead: (notification) => {
      markNotificationRead.mutate({ notificationId: notification.id });
    },
    onOpenRemoved: (workspaceName) => {
      onOpenWorkspaceJoin?.({ kind: "removed", workspaceName });
    },
  };

  const inbox = (
    <InboxScreen
      key={JSON.stringify(verification ?? null)}
      service={service}
      inboxes={inboxes}
      feed={feed}
      computersState={{
        loaded: computers !== undefined,
        failed: computersFailed,
        onRetry: refreshComputers,
        accountName: account.name,
        onConfirmDevice,
      }}
      onRetry={(id) => {
        refreshComputers();
        retry(id);
        accountBots.refresh();
        void workspaceInbox.refetch();
      }}
      initialVerification={verification}
      selected={selected}
      sidebar={split}
      onInlineReply={onInlineReply}
      openTerminal={openTerminal}
      showInSpaces={showInSpaces}
      onSettings={() => setSettings(true)}
      botTasks={accountBots.inboxTasks}
      mutedBotKeys={mutedBotKeys}
      onOpenBot={openBotWithContext}
      onViewBotCard={setInspectingCard}
      onAnswerBotQuestion={answerBotTaskCard}
      onToggleMuteBot={toggleBotMute}
      onOpenQueue={() => setQueueOpen(true)}
      workspaceItems={workspaceItems}
      workspaceNotifications={workspaceNotifications}
      workspaceHandlers={workspaceHandlers}
    />
  );

  const botsTab = (
    <BotsListScreen
      entries={accountBots.entries}
      prefs={botPrefs}
      now={now}
      loading={accountBots.loading}
      onOpenBot={openBotWithContext}
      onNewBot={() => setNewBotOpen(true)}
      onToggleMute={toggleBotMute}
      onTogglePin={toggleBotPin}
    />
  );
  return (
    <View style={styles.root}>
      {settings && (
        <SafeAreaView
          style={styles.root}
          className="bg-surface-grouped"
          edges={split ? [] : ["top", "bottom"]}
        >
          <SettingsScreen
            service={service}
            account={account}
            computers={computers?.environments}
            readAt={readAt}
            inboxes={inboxes}
            onDone={() => setSettings(false)}
            onOpenAccount={() => {
              setSettings(false);
              onOpenAccount();
            }}
            onOpenComputer={(computer) => {
              setSettings(false);
              showInSpaces(computer);
            }}
          />
        </SafeAreaView>
      )}
      <View style={settings ? styles.hidden : styles.root}>
        {!split ? (
          <HomeTabBar
            items={tabItems(attention)}
            selected={tab}
            onSelect={onTab}
            inbox={inbox}
            // Every tab root is a single-item native stack (decision 0125). Bots keeps its in-content
            // header until SIGO-659 gives it a `PageHeader`; PageStack pads the status bar meanwhile.
            bots={<PageStack>{botsTab}</PageStack>}
            spaces={
              <SpacesPage
                inboxes={inboxes}
                onSettings={() => setSettings(true)}
                onOpenTerminal={openTerminal}
                onOpenComputer={showInSpaces}
                back={spacesBack}
              >
                {spaces}
              </SpacesPage>
            }
            hidden={settings}
          />
        ) : (
          <View style={styles.search}>
            <SearchField
              placeholder="Jump to terminal or Space"
              value={query}
              onChangeText={setQuery}
              testID="sidebar-search"
              clearTestID="sidebar-search-clear"
            />
          </View>
        )}
        {split && (
          <>
            {searching && (
              <SidebarSearchResults
                result={searchSidebar(inboxes, query)}
                onOpenTerminal={(reference, title, place) => {
                  setQuery("");
                  openTerminal(reference, title, place);
                }}
                onOpenComputer={(computer) => {
                  setQuery("");
                  onSpacesOpen(true);
                  showInSpaces(computer);
                }}
              />
            )}
            <View style={searching ? styles.hidden : styles.root}>
              <BotsSidebarSection
                entries={accountBots.entries}
                prefs={botPrefs}
                now={now}
                selected={selectedBot}
                onSelectBot={openBotWithContext}
                onNewBot={() => setNewBotOpen(true)}
              />
              <View style={styles.root}>{inbox}</View>
              <View testID="sidebar-spaces" style={styles.docked}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Spaces"
                  accessibilityState={{ expanded: spacesOpen }}
                  testID="sidebar-spaces-toggle"
                  onPress={() => onSpacesOpen(!spacesOpen)}
                  style={[styles.spacesHeader, { borderTopColor: colors.line }]}
                >
                  <Text className="flex-1 text-title-lg font-semibold text-fg">Spaces</Text>
                  <Icon
                    accessible={false}
                    name={spacesOpen ? "chevron-down" : "chevron-up"}
                    size={14}
                    color={colors.fgMuted}
                  />
                </Pressable>
                {/* Spaces in the iPad sidebar scrolls independently; safe area on phones is handled by native tabs. */}
                <View
                  className="bg-surface-grouped"
                  style={spacesOpen ? styles.spacesContent : styles.hidden}
                >
                  {spaces}
                </View>
              </View>
            </View>
          </>
        )}
      </View>
      <NewBotModal
        visible={newBotOpen}
        computers={computers?.environments ?? []}
        cloudUsage={accountBots.cloudUsage}
        existingCount={accountBots.entries.length}
        onClose={() => setNewBotOpen(false)}
        onUpgrade={() => {
          setNewBotOpen(false);
          setSettings(true);
        }}
        onProvisionCloud={() => accountBots.provisionCloudEnvironment()}
        onCreate={async (environmentId, request) => {
          const created = await accountBots.createBotOnEnvironment(environmentId, request);
          const computer = computers?.environments.find((item) => item.id === environmentId);
          openBot({ environmentId, botId: created.id }, computer?.name ?? "Cloud computer", true);
        }}
      />
      {inspectingCard?.pendingCard && (
        <BotDecisionScreen
          service={service}
          environmentId={inspectingCard.environmentId}
          botName={inspectingCard.botName}
          card={inspectingCard.pendingCard}
          moreCount={Math.max(0, attention - 1)}
          onClose={() => setInspectingCard(undefined)}
          onAnswer={(answer) => answerBotTaskCard(inspectingCard, answer)}
          onReply={async (text) => {
            const card = inspectingCard.pendingCard;
            if (!card) return;
            await accountBots.replyBotDecision(inspectingCard.environmentId, {
              botId: inspectingCard.botId,
              cardId: card.id,
              text,
              operationId: `${card.id}-${Date.now()}`,
            });
          }}
          onOpenTerminal={(reference) => openTerminal(reference, inspectingCard.title)}
          onOpenPreview={async (proofId, wake) => {
            const transport = createMobileBotTransport(
              relayConnectionFor(service, inspectingCard.environmentId),
            );
            const res = wake
              ? await wakeLivePreview(transport, inspectingCard.botId, proofId)
              : await openLivePreview(transport, {
                  botId: inspectingCard.botId,
                  proofId,
                });
            return res.ok ? res : { ok: false as const, note: res.note };
          }}
          onFetchDiff={async (proofId, filePath) => {
            const transport = createMobileBotTransport(
              relayConnectionFor(service, inspectingCard.environmentId),
            );
            return getProofDiff(transport, {
              botId: inspectingCard.botId,
              proofId,
              ...(filePath !== undefined && { filePath }),
            });
          }}
        />
      )}
      <MobileQueueScreen
        visible={queueOpen}
        service={service}
        botTasks={accountBots.inboxTasks}
        terminalEntries={terminalAttentionEntries}
        now={now}
        onClose={() => setQueueOpen(false)}
        onAnswerBotCard={answerBotTaskCard}
        onReplyBotCard={async (entry, text) => {
          const card = entry.pendingCard;
          if (!card) return;
          await accountBots.replyBotDecision(entry.environmentId, {
            botId: entry.botId,
            cardId: card.id,
            text,
            operationId: `${card.id}-${Date.now()}`,
          });
        }}
        onOpenBotPreview={async (entry, proofId, wake) => {
          const transport = createMobileBotTransport(
            relayConnectionFor(service, entry.environmentId),
          );
          const res = wake
            ? await wakeLivePreview(transport, entry.botId, proofId)
            : await openLivePreview(transport, { botId: entry.botId, proofId });
          return res.ok ? res : { ok: false as const, note: res.note };
        }}
        onFetchBotDiff={async (entry, proofId, filePath) => {
          const transport = createMobileBotTransport(
            relayConnectionFor(service, entry.environmentId),
          );
          return getProofDiff(transport, {
            botId: entry.botId,
            proofId,
            ...(filePath !== undefined && { filePath }),
          });
        }}
        onOpenTerminal={(reference, title) => openTerminal(reference, title)}
        onTerminalKey={async (entry, key) => {
          if (!entry.request) return;
          const mapped =
            key === "1" || key === "2" || key === "3" || key === "enter"
              ? ({ kind: "key", key } as const)
              : key === "escape"
                ? ({ kind: "key", key: "esc" } as const)
                : ({ kind: "text", text: key } as const);
          await replyInboxRequest(
            relayConnectionFor(service, entry.reference.environmentId),
            entry.request,
            mapped,
            AbortSignal.timeout(25_000),
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  hidden: { display: "none" },
  search: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  spacesHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  /** Spaces is docked at the bottom up to 45% of sidebar height (design decision); content scrolls inside. */
  docked: { maxHeight: "45%", flexShrink: 1 },
  spacesContent: { flexShrink: 1 },
});
