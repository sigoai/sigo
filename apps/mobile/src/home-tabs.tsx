import { remoteEnvironmentKey } from "@sigo/state";
import { useShallow, useStore } from "@sigo/state/react";
import { viewedTurnKey, type TerminalReference } from "@sigo/terminals/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";

import type { AccountsActions } from "./account/accounts-sheet.tsx";
import { agentKey } from "./account/computer-tree.ts";
import { useLarkSuggestion } from "./account/sign-in-methods.ts";
import { useComputers } from "./account/use-computers.ts";
import { botsThatWait } from "./bots/bot-rows.ts";
import { BotsListScreen, type SelectedBotRef } from "./bots/bots-list-screen.tsx";
import { useAccountBots } from "./bots/use-account-bots.ts";
import { markInboxEntry } from "./environment-api.ts";
import {
  mobileChannelDemand,
  relayConnectionFor,
  selectMobileComputer,
} from "./environment/relay.ts";
import { useApprovedReads } from "./environment/use-approved-reads.ts";
import { useMobilePrewarm } from "./environment/use-mobile-prewarm.ts";
import { HomeOverlays } from "./home-tabs-overlays.tsx";
import { HomeTabsShell } from "./home-tabs-shell.tsx";
import { accountInboxView, inboxEntryForReference } from "./inbox/inbox-view.ts";
import { Places } from "./inbox/places.tsx";
import { TerminalsScreen } from "./inbox/terminals-screen.tsx";
import { terminalsSpaceStore } from "./inbox/terminals-space-store.ts";
import { noConnectionNote } from "./inbox/terminals-view.ts";
import { useAccountInbox } from "./inbox/use-account-inbox.ts";
import type { InboxVerification } from "./inbox/use-inbox-verification.ts";
import { useNow } from "./inbox/use-now.ts";
import { useTerminals } from "./inbox/use-terminals.ts";
import { useLiveActivitySync } from "./live-activity.ts";
import { useAccountPushSync } from "./push-notifications.ts";
import { useSearchItems } from "./search/use-search-items.ts";
import type { SettingsPage } from "./settings/settings-page.ts";
import { usePushPreferenceSync } from "./settings/use-push-preference-sync.ts";
import { rememberOpened } from "./storage/preferences-storage.ts";
import { TasksScreen } from "./tasks/tasks-screen.tsx";
import type { TerminalPlace } from "./terminal-link.ts";
import {
  useSheet,
  type HomeTabKey,
  type SheetController,
  type SideMenuMethods,
} from "./ui/index.ts";
import type { TaskTarget } from "./workspaces/task-waiting.ts";
import { useContainerInbox } from "./workspaces/use-container-inbox.ts";
import type { MobileWorkspaceJoinTarget } from "./workspaces/workspace-join-state.ts";

// The signed-in home of the phone (decision 0234): Terminals, Bots and Tasks, with Search beside them. On a wide screen
// the same pages are the column at the left (decision 0235).

export type HomeTab = HomeTabKey;

const NONE: readonly never[] = [];

/** Goes where the sheet leads once it has left, so what opens is not behind it. */
async function presentThen(sheet: SheetController<() => void>) {
  const chosen = await sheet.present();
  if (chosen.status === "confirmed") chosen.value();
}

export function HomeTabs({
  service,
  split,
  selected,
  selectedBot,
  currentEnvironmentId,
  viewed,
  active,
  inboxActive,
  networkEpoch,
  tab,
  onTab,
  verification,
  openTerminal,
  openBot,
  openChanges,
  account,
  accounts,
  onSignOut,
  onDeleteAccount,
  onExpired,
  activeWorkspace,
  onWorkspaceJoined,
  onOpenTask,
  onOpenWorkspaceJoin,
  onActiveWorkspaceRemoved,
}: {
  service: URL;
  /** The list stands beside what is open, on a wide screen. */
  split: boolean;
  /** What is open beside the list. */
  selected: TerminalReference | undefined;
  selectedBot: SelectedBotRef | undefined;
  /** The computer of the page that is open. */
  currentEnvironmentId?: string | undefined;
  viewed: TerminalReference | undefined;
  /** App is in foreground: pause all Inbox streams when backgrounded. */
  active: boolean;
  /** Whether the list is on the screen: the terminals that wait are followed only then. */
  inboxActive: boolean;
  /** Counts up each time the network comes back. */
  networkEpoch: number;
  tab: HomeTab;
  onTab: (tab: HomeTab) => void;
  /** Request carried by tapping a push notification; verified upon entering Terminals. */
  verification: InboxVerification | undefined;
  /** `place`: working directory and computer name for the subtitle of the page. */
  openTerminal: (reference: TerminalReference, title?: string, place?: TerminalPlace) => void;
  openBot: (ref: SelectedBotRef) => void;
  /** The changed files of a Space, read through one of its terminals. */
  openChanges: (reference: TerminalReference, title: string) => void;
  account: { name: string; email: string };
  accounts: AccountsActions;
  onSignOut?: (() => void) | undefined;
  onDeleteAccount?: (() => Promise<void>) | undefined;
  onExpired: () => void;
  /** Currently active Workspace in this mobile session; triggers removed state when access is revoked. */
  activeWorkspace?: { readonly id: string; readonly name: string } | undefined;
  onWorkspaceJoined?: ((workspace: Workspace) => void) | undefined;
  onOpenTask?: ((target: TaskTarget) => void) | undefined;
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
  const places = useRef<SideMenuMethods>(null);
  const { chosen, front } = useStore(terminalsSpaceStore, (state) => state);
  const foregroundComputer =
    currentEnvironmentId ??
    computers?.environments.find(({ id }) => id === front)?.id ??
    computers?.environments.find(({ online }) => online)?.id;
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
    waiting,
    notifications: workspaceNotifications,
    handlers: workspaceHandlers,
    refetch: refetchContainers,
  } = useContainerInbox({
    service,
    active,
    now,
    activeContainer: activeWorkspace,
    onJoined: onWorkspaceJoined,
    onOpenTask,
    onOpenJoin: onOpenWorkspaceJoin,
    onRemoved: onActiveWorkspaceRemoved,
  });

  usePushPreferenceSync(service, inboxes);
  /** The page of Settings to open with; the sheet lies over the mounted tabs, so they keep their state. */
  const [settings, setSettings] = useState<SettingsPage>();
  useLarkSuggestion(
    service,
    accounts.user?.id,
    useCallback(() => setSettings("methods"), [setSettings]),
  );
  const newBotSheet = useSheet<() => void>();
  const [searchOpen, setSearchOpen] = useState(false);
  /** What was written for a new agent. It stays when its sheet is closed. */
  const [words, setWords] = useState("");
  const compose = useSheet();
  const accountsSheet = useSheet<() => void>();
  const seen = useRef<string>(undefined);
  const entry = viewed && inboxEntryForReference(inboxes, viewed);
  const completion = entry?.group === "done" ? viewedTurnKey(entry) : undefined;
  const token = viewed && feed.connectionToken(viewed.environmentId);
  const confirmSeen = useEffectEvent(() => {
    if (!active || !viewed || !token || (settings !== undefined && !split)) {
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

  function goToTerminal(reference: TerminalReference, title?: string, place?: TerminalPlace) {
    rememberOpened(agentKey(reference));
    places.current?.close();
    openTerminal(reference, title, place);
  }
  function goToBot(ref: SelectedBotRef) {
    rememberOpened(`${ref.environmentId}:${ref.botId}`);
    openBot(ref);
  }

  /** The phone itself has no connection. */
  const still = computersFailed && !inboxes.some(({ connected }) => connected);
  const own = computers?.environments ?? NONE;
  const searchItems = useSearchItems({
    computers: own,
    inboxes,
    bots: accountBots.entries,
    now,
    openTerminal: goToTerminal,
    openBot: goToBot,
    showTerminals: () => onTab("inbox"),
    openSettings: setSettings,
  });
  const computersState = {
    loaded: computers !== undefined,
    failed: computersFailed,
    onRetry: refreshComputers,
    accountName: account.name,
    onConfirmDevice: () => setSettings("device"),
  };
  const terminals = useTerminals({
    followed: liveIds,
    inboxes,
    computers: own,
    computersState,
    people: workspaceItems,
    waitingCount: waiting.count,
    notifications: workspaceNotifications,
    readAt,
    now,
  });
  function retryComputer(id: string) {
    refreshComputers();
    retry(id);
    accountBots.refresh();
    refetchContainers();
  }
  const openPlaces = () => places.current?.open();
  const onMenu = split ? undefined : openPlaces;
  // Android has Search in the bar of each page; iOS has it beside the tabs.
  const onSearch = Platform.OS === "android" ? () => setSearchOpen(true) : undefined;

  return (
    <View style={styles.fill}>
      <Places
        ref={places}
        service={service}
        split={split}
        locked={tab === "search"}
        narrows={tab === "inbox"}
        computers={own}
        terminals={terminals}
        loading={!computersState.loaded && !computersState.failed}
        live={inboxActive}
        networkEpoch={networkEpoch}
        accountName={account.name}
        onRetry={(id) => {
          if (id !== undefined) return retryComputer(id);
          refreshComputers();
          for (const { computer } of inboxes) retryComputer(computer.id);
        }}
        onConfirmDevice={computersState.onConfirmDevice}
        onSettings={() => setSettings("open")}
        onAccounts={() => void presentThen(accountsSheet)}
        onPlace={() => onTab("inbox")}
      >
        <HomeTabsShell
          split={split}
          tab={tab}
          onTab={onTab}
          counts={{
            inbox:
              accountInboxView(inboxes, { kind: "all" }).attention +
              workspaceItems.length +
              waiting.count,
            bots: botsThatWait(accountBots.entries),
          }}
          pages={{
            inbox: (
              <TerminalsScreen
                key={JSON.stringify(verification ?? null)}
                service={service}
                inboxes={inboxes}
                feed={feed}
                live={inboxActive}
                computers={computers?.environments}
                computersState={computersState}
                terminals={terminals}
                foreground={foregroundComputer}
                networkEpoch={networkEpoch}
                selected={selected}
                onRetry={retryComputer}
                initialVerification={verification}
                openTerminal={goToTerminal}
                onOpenChanges={openChanges}
                onNew={() => void compose.present()}
                onPlaces={openPlaces}
                split={split}
                onSearch={onSearch}
                workspaceItems={workspaceItems}
                workspaceWaiting={waiting}
                workspaceNotifications={workspaceNotifications}
                workspaceHandlers={workspaceHandlers}
              />
            ),
            bots: (
              <BotsListScreen
                entries={accountBots.entries}
                now={now}
                status={accountBots.status}
                stale={still ? noConnectionNote(readAt || null, now) : undefined}
                selected={selectedBot}
                onRetry={accountBots.retry}
                onOpenBot={goToBot}
                onNewBot={() => void presentThen(newBotSheet)}
                onSeePlans={() => setSettings("plan")}
                onSearch={onSearch}
                onMenu={onMenu}
              />
            ),
            tasks: <TasksScreen onSearch={onSearch} onMenu={onMenu} />,
          }}
          search={{
            items: searchItems,
            away: own.filter(({ online }) => !online).map(({ name }) => name),
            onStart: (asked) => {
              setWords(asked);
              void compose.present();
            },
          }}
          searchOpen={searchOpen}
          onCloseSearch={() => setSearchOpen(false)}
        />
      </Places>
      <HomeOverlays
        accountBots={accountBots}
        newBot={{
          controller: newBotSheet,
          service,
          computers: computers?.environments ?? [],
          onSeePlans: () => setSettings("plan"),
          openBot: goToBot,
        }}
        compose={{
          controller: compose,
          service,
          computers: own,
          shown: chosen,
          text: words,
          onText: setWords,
          offline: still,
          onStarted: goToTerminal,
        }}
        accounts={{ ...accounts, controller: accountsSheet, service }}
        settingsPage={settings}
        settings={{
          service,
          account,
          computers: computers?.environments,
          inboxes,
          split,
          onDone: () => setSettings(undefined),
          onOpenTerminal: goToTerminal,
          accounts,
          onSignOut,
          onDeleteAccount,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
