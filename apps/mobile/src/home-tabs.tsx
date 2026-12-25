import type { BotDecisionAnswer, BotTaskInboxEntry } from "@sigo/bots/contract";
import { remoteEnvironmentKey } from "@sigo/state";
import { useShallow, useStore } from "@sigo/state/react";
import { viewedTurnKey, type TerminalReference } from "@sigo/terminals/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";

import { HomeSpacesTab } from "./account/home-spaces-tab.tsx";
import type { OpenedSpaceTarget } from "./account/space-target.ts";
import type { IndexedSpace } from "./account/spaces-home.tsx";
import { useComputers } from "./account/use-computers.ts";
import { useBotPreferences } from "./bots/bot-preferences.ts";
import {
  BotsListScreen,
  BotsSidebarSection,
  type SelectedBotRef,
} from "./bots/bots-list-screen.tsx";
import { useAccountBots } from "./bots/use-account-bots.ts";
import { markInboxEntry } from "./environment-api.ts";
import { mobileDeviceLabel } from "./environment/device-label.ts";
import {
  mobileChannelDemand,
  relayConnectionFor,
  selectMobileComputer,
} from "./environment/relay.ts";
import { useApprovedReads } from "./environment/use-approved-reads.ts";
import { useMobilePrewarm } from "./environment/use-mobile-prewarm.ts";
import { HomeOverlays } from "./home-tabs-overlays.tsx";
import { HomeTabsShell } from "./home-tabs-shell.tsx";
import {
  InboxScreen,
  type InboxVerification,
  type InlineQuickReply,
} from "./inbox/inbox-screen.tsx";
import { accountInboxView, inboxEntryForReference } from "./inbox/inbox-view.ts";
import { useAccountInbox } from "./inbox/use-account-inbox.ts";
import { useNow } from "./inbox/use-now.ts";
import { useLiveActivitySync } from "./live-activity.ts";
import type { BackAction } from "./page-header/page-header.ts";
import { useAccountPushSync } from "./push-notifications.ts";
import { usePushPreferenceSync } from "./settings/use-push-preference-sync.ts";
import type { TerminalPlace } from "./terminal-link.ts";
import { useContainerInbox } from "./workspaces/use-container-inbox.ts";
import type { MobileWorkspaceJoinTarget } from "./workspaces/workspace-join-state.ts";

// Signed-in home screen: phone screens use native bottom tabs `Inbox / Bots / Spaces` (launching on Inbox, Decision 0053).
// Wide windows (iPad split view, IPadSplit) mirror desktop in `SplitSidebar`: jump search in the column bar, Bots section, Inbox, and docked Spaces at bottom.

export type HomeTab = "inbox" | "bots" | "spaces";

export function HomeTabs({
  service,
  split,
  selected,
  selectedBot,
  currentEnvironmentId,
  viewed,
  onInlineReply,
  active,
  inboxActive,
  spacesOpen,
  onSpacesOpen,
  tab,
  onTab,
  verification,
  spacesNode,
  indexedSpaces,
  spacesBack,
  openSpace,
  openTerminal,
  openBot,
  showInSpaces,
  account,
  onOpenAccount,
  onConfirmDevice,
  onSignOut,
  onDeleteAccount,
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
  currentEnvironmentId?: string | undefined;
  viewed: TerminalReference | undefined;
  /** In wide windows, Quick reply opens inline in the right pane instead of a modal sheet. */
  onInlineReply: ((reply: InlineQuickReply) => void) | undefined;
  /** App is in foreground: pause all Inbox streams when backgrounded. */
  active: boolean;
  /** Whether the Inbox is on the screen: the terminals that wait are followed only then. */
  inboxActive: boolean;
  /** Whether the Spaces section is expanded in wide windows; the shell uses this to decide whether to keep polling (SIGO-195 review A9). */
  spacesOpen: boolean;
  onSpacesOpen: (open: boolean) => void;
  tab: HomeTab;
  onTab: (tab: HomeTab) => void;
  /** Request carried by tapping a push notification; verified upon entering Inbox. */
  verification: InboxVerification | undefined;
  spacesNode: ReactNode;
  /** Indexed Spaces across connected computers for navigation-bar search. */
  indexedSpaces?: readonly IndexedSpace[] | undefined;
  /** Optional in-tab back action (e.g. leaving device confirmation). */
  spacesBack?: BackAction | undefined;
  /** Push IOSSpaceDetail for the selected Space. */
  openSpace: (target: OpenedSpaceTarget) => void;
  /** `title`: known terminal title when opened from sidebar; `place`: working directory and computer name for the right-pane subtitle. */
  openTerminal: (reference: TerminalReference, title?: string, place?: TerminalPlace) => void;
  /** Open a Bot conversation (full-screen on phone, right pane on iPad). */
  openBot: (ref: SelectedBotRef, environmentName: string, online: boolean) => void;
  /** Switch to Computers and focus this computer. */
  showInSpaces: (computer: { id: string; name: string }) => void;
  /** Account shown in the Settings account section. */
  account: { name: string; email: string };
  /** Legacy account row fallback when Settings does not host Sign out / Delete account. */
  onOpenAccount?: (() => void) | undefined;
  /** Confirm the `sigo login` device code on this phone from the zero-computer guide. */
  onConfirmDevice: () => void;
  onSignOut?: (() => void) | undefined;
  onDeleteAccount?: (() => Promise<void>) | undefined;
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
  const foregroundComputer =
    currentEnvironmentId ?? computers?.environments.find(({ online }) => online)?.id;
  const liveIds = useStore(
    mobileChannelDemand,
    useShallow((demanded) => {
      const ids = new Set(
        computers?.environments
          .filter(({ id }) =>
            demanded.has(remoteEnvironmentKey({ origin: service.origin, environmentId: id })),
          )
          .map(({ id }) => id),
      );
      if (foregroundComputer) ids.add(foregroundComputer);
      return ids;
    }),
  );
  const accountBots = useAccountBots(
    service,
    { computers: computers?.environments, failed: computersFailed, retry: refreshComputers },
    active,
    foregroundComputer,
  );
  const cloud = accountBots.cloudUsage;
  useEffect(() => {
    selectMobileComputer(service, foregroundComputer);
  }, [service, foregroundComputer]);
  useApprovedReads(service, foregroundComputer);
  useMobilePrewarm(service, active ? computers?.environments : undefined, cloud);
  const { feed, inboxes, retry } = useAccountInbox(
    service,
    computers?.environments,
    active,
    liveIds,
  );
  const now = useNow();
  const {
    items: workspaceItems,
    notifications: workspaceNotifications,
    handlers: workspaceHandlers,
    refetch: refetchContainers,
  } = useContainerInbox({
    service,
    active,
    now,
    activeContainer: activeWorkspace,
    onJoined: onWorkspaceJoined,
    onOpenJoin: onOpenWorkspaceJoin,
    onRemoved: onActiveWorkspaceRemoved,
  });

  const {
    prefs: botPrefs,
    toggleMute: toggleBotMute,
    togglePin: toggleBotPin,
  } = useBotPreferences();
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
  /** Settings sheet is open (presented over the mounted tabs). */
  const [settings, setSettings] = useState(false);
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [inspectingCard, setInspectingCard] = useState<BotTaskInboxEntry | undefined>(undefined);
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

  const inbox = (
    <InboxScreen
      key={JSON.stringify(verification ?? null)}
      service={service}
      inboxes={inboxes}
      feed={feed}
      live={inboxActive && !queueOpen}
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
        refetchContainers();
      }}
      initialVerification={verification}
      selected={selected}
      sidebar={split}
      // The Bots section scrolls inside the sidebar Inbox so the Inbox list stays the column bar's tracked scroll view.
      sidebarLeading={
        split && (
          <BotsSidebarSection
            entries={accountBots.entries}
            prefs={botPrefs}
            now={now}
            status={accountBots.status}
            onRetry={accountBots.retry}
            selected={selectedBot}
            onSelectBot={openBotWithContext}
            onNewBot={() => setNewBotOpen(true)}
          />
        )
      }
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
      status={accountBots.status}
      onRetry={accountBots.retry}
      onOpenBot={openBotWithContext}
      onNewBot={() => setNewBotOpen(true)}
      onToggleMute={toggleBotMute}
      onTogglePin={toggleBotPin}
    />
  );
  return (
    <View style={{ flex: 1 }}>
      <HomeTabsShell
        settingsOpen={settings}
        service={service}
        account={account}
        computers={computers?.environments}
        readAt={readAt}
        inboxes={inboxes}
        onCloseSettings={() => setSettings(false)}
        onOpenAccount={
          onOpenAccount
            ? () => {
                setSettings(false);
                onOpenAccount();
              }
            : undefined
        }
        onOpenComputer={(computer) => {
          setSettings(false);
          showInSpaces(computer);
        }}
        onSignOut={onSignOut}
        onDeleteAccount={onDeleteAccount}
        split={split}
        tab={tab}
        attention={attention}
        onTab={onTab}
        inbox={inbox}
        botsTab={botsTab}
        spacesNode={spacesNode}
        spacesTabNode={
          <HomeSpacesTab
            service={service}
            computers={computers?.environments}
            inboxes={inboxes}
            indexedSpaces={indexedSpaces}
            accountName={account.name}
            onConfirmDevice={onConfirmDevice}
            openSpace={openSpace}
            openTerminal={openTerminal}
            onOpenComputer={showInSpaces}
            spacesBack={spacesBack}
            spacesNode={spacesNode}
          />
        }
        indexedSpaces={indexedSpaces}
        spacesOpen={spacesOpen}
        onSpacesOpen={onSpacesOpen}
        spacesBack={spacesBack}
        openSpace={openSpace}
        openTerminal={openTerminal}
      />
      <HomeOverlays
        service={service}
        accountBots={accountBots}
        attention={attention}
        now={now}
        openTerminal={openTerminal}
        answerBotTaskCard={answerBotTaskCard}
        terminalAttentionEntries={terminalAttentionEntries}
        overlays={{
          newBot: {
            open: newBotOpen,
            computers: computers?.environments ?? [],
            existingCount: accountBots.entries.length,
            onOpen: () => setNewBotOpen(true),
            onClose: () => setNewBotOpen(false),
            onOpenSettings: () => setSettings(true),
            openBot: (ref, name, online) => openBot(ref, name, online),
          },
          decision: { entry: inspectingCard, onClose: () => setInspectingCard(undefined) },
          queue: { open: queueOpen, onClose: () => setQueueOpen(false) },
        }}
      />
    </View>
  );
}
