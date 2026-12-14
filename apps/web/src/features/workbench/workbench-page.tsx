import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { useConnectionNotice } from "@sigo/environment/headless";
import { createFilesTreeModel, type FilesTreeModel } from "@sigo/files/client";
import { useStore } from "@sigo/state/react";
import {
  sameTerminalReference,
  type TerminalDirectory,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  Outlet,
  useLocation,
  useMatch,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import {
  Alert,
  AlertDescription,
  Button,
  buttonVariants,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  Skeleton,
} from "../../ui/index.ts";
import { BotChatView } from "../bots/bot-chat-view.tsx";
import { BOT_ROUTE, botFromParams } from "../bots/bot-links.ts";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { DesktopCoreLost } from "../desktop/desktop-core-lost.tsx";
import {
  DesktopRequiredUpdateBanner,
  useRequiredDesktopUpdate,
} from "../desktop/desktop-update-prompts.tsx";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopEnvironments } from "../desktop/use-desktop.ts";
import { useHostDaemonPresence } from "../desktop/use-host-daemon-restarts.ts";
import { ApprovalRequests, WaitingForApproval } from "../devices/approval-views.tsx";
import { useDeviceNoticeCount } from "../devices/desktop-devices.tsx";
import { NewDeviceNotices } from "../devices/device-views.tsx";
import { useDeviceActions, useNewDevices } from "../devices/use-devices.ts";
import { devInstance } from "../environment/dev-instance.ts";
import { browserDeviceLabel } from "../environment/device-label.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { RelayTimingOverlay } from "../environment/relay-timing-overlay.tsx";
import { remoteRefusal, type RemoteRefusal } from "../environment/remote-access.ts";
import {
  environmentQuery,
  useEnvironmentActions,
  useEnvironmentQuery,
} from "../environment/use-environment.ts";
import { useLocalCore } from "../environment/use-local-environment.ts";
import { pinFileTargetAsPane } from "../files/file-pane-pin.ts";
import {
  isFilePanePinningEnabled,
  useRegisterFilePeekOpener,
  type OpenFilePaneOptions,
} from "../files/file-pane-requests.ts";
import { FilePeekOverlay } from "../files/file-peek-overlay.tsx";
import { selectPeekPathFromRail, type FilePeekTarget } from "../files/file-peek-state.ts";
import { getFilesChannelClient } from "../files/files-channel-registry.ts";
import { useFilesRailOpen } from "../files/files-rail-state.ts";
import { FilesRail, FilesRailToggleButton } from "../files/files-rail.tsx";
import { locateTerminal } from "../inbox/use-inbox-navigation.ts";
import { remoteFilesScope, webAccess } from "../security/access-scopes.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { TERMINAL_ROUTE } from "../terminals/terminal-links.ts";
import { linkedWorkspaceResource } from "../workspaces/workspaces-links.ts";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import { computerSpaces } from "./computer-spaces.ts";
import { WorkbenchConnectionBanner } from "./connection-banners.tsx";
import { resolveConnectionScopes } from "./connection-scopes.ts";
import { CoreLinkContext, useCoreReconnect, type PaneInterruption } from "./core-link.ts";
import { DeskShell, useDeskShellElement } from "./desk-shell.tsx";
import { EmptyWorkArea } from "./empty-work-area.tsx";
import { useFocusedTerminal } from "./focused-terminal.ts";
import { layoutQuery } from "./layout-api.ts";
import { layoutReadable } from "./layout-status.ts";
import { TerminalPeekContext } from "./peek/terminal-peek-context.ts";
import { TerminalPeek } from "./peek/terminal-peek.tsx";
import { usePeekFocusRestore } from "./peek/use-peek-focus-restore.ts";
import { ScratchEntryContext, ScratchEntrySlot } from "./scratch/scratch-entry.tsx";
import { ScratchSheet, ScratchSheetPresence } from "./scratch/scratch-sheet.tsx";
import { resolveScratchConnectionState } from "./scratch/scratch-state.ts";
import { useScratchController } from "./scratch/use-scratch-controller.ts";
import { runShortcut, useShortcut } from "./shortcuts.ts";
import {
  defaultSpaceSelection,
  resolveSpaceSelection,
  type SpaceSelection,
} from "./space-selection.ts";
import { terminalTargetKey } from "./terminal-pane-targets.ts";
import {
  focusScene,
  useWindowScene,
  WindowSceneRole,
  type WindowSceneRequest,
  type WindowSceneTarget,
} from "./window-scene.ts";
import { SidebarAnchorControls, useSidebarCollapsed } from "./workbench-chrome.tsx";
import { WorkbenchContext, computerWorkbench, useWorkbench } from "./workbench-context.ts";
import { WorkbenchArea, WorkbenchLayer } from "./workbench-layout.tsx";
import { workbenchLink, workbenchSearchSchema, type WorkbenchSearch } from "./workbench-links.ts";
import { workbenchPosition } from "./workbench-position.ts";
import { WorkbenchSidebar } from "./workbench-sidebar.tsx";
import { WorkbenchTabStatus } from "./workbench-status.tsx";
import { useWorkbenchStores, type WorkbenchPeekState } from "./workbench-stores.tsx";

const REFUSALS: Record<RemoteRefusal, string> = {
  not_in_account: "This computer is not in your account, or it was unlinked. Check My computers.",
  grant_rejected: "This computer did not accept this connection credential. Please try again.",
  device_revoked:
    "This browser's access was revoked on this computer. If this was a mistake, run sigo devices restore on the computer and reconnect.",
  approval_denied:
    "This computer denied this browser's access request. If that wasn't you, check whether your account was compromised.",
};

/**
 * Resolve the URL-selected Space against the directory and selected core layout (`resolveSpaceSelection`) so sidebar and main area share the same result.
 * Treat references to missing cores or Spaces as unselected and replace invalid search params without adding a history entry.
 */
function useSelectedSpace(
  requested: SpaceSelection | undefined,
  directory: TerminalDirectory | undefined,
  computerOnline: boolean,
) {
  const { client } = useWorkbench();
  const core = requested && directory?.cores.find((core) => core.coreId === requested.coreId);
  const coreId = core ? core.coreId : "";
  // Shares the same layout query cache as the sidebar Spaces section; avoid concluding while refetching so newly created Spaces are not treated as invalid before cache writeback.
  // Do not poll when the computer or machine target is offline; core/status updates re-enable it on recovery (SIGO-195 review A5).
  const layout = useQuery(
    layoutQuery(
      coreId ? client : undefined,
      coreId,
      computerOnline && layoutReadable("online", core?.machine),
    ),
  );
  const settled = layout.isSuccess && !layout.isFetching;
  const spaceIds = settled ? (layout.data.value?.spaces ?? []).map(({ id }) => id) : undefined;
  return {
    ...resolveSpaceSelection(requested, directory, spaceIds),
    layoutKnown: settled || layout.isError,
  };
}

/**
 * Workbench outer frame: sidebar, shortcuts, and sidebar collapsed state. Switching computers (Inbox, Cmd+K, Cmd+J, history back/forward)
 * keeps the frame mounted so sidebar section collapse, Inbox focus, and per-computer Inbox streams persist; the main area mounts one layer per computer so connection states stay isolated.
 * Environment queries are keyed by environment identity, so the frame and main area read the same directory.
 */
interface WorkbenchPageProps {
  search: WorkbenchSearch;
  initial: WindowSceneTarget | undefined;
}

/** URL Space is invalid (deleted or core gone): replace with a computer-only URL without adding a history entry. */
function useInvalidSpaceRedirect(
  environmentId: string,
  requested: string | undefined,
  invalid: boolean,
) {
  const router = useRouter();
  useLayoutEffect(() => {
    if (!invalid) return;
    const link = workbenchLink(environmentId);
    const location = router.parseLocation(router.history.location);
    if (location.pathname !== router.buildLocation(link).pathname) return;
    if (workbenchSearchSchema.parse(location.search).space !== requested) return;
    void router.navigate({ ...link, replace: true });
  }, [router, environmentId, requested, invalid]);
}

function WorkbenchFrame({ search, initial }: WorkbenchPageProps) {
  const stores = useWorkbenchStores();
  const { chromeStore } = stores;
  const { host, client, local, localEnvironmentId, environmentId } = useWorkbench();
  const desktop = host;
  const desktopBridge = useDesktopBridge();
  const legacyEntry = useMatch({ from: TERMINAL_ROUTE, shouldThrow: false });
  const router = useRouter();
  const routedPeekLocation = useLocation({ select: peekSceneKey });
  const currentBot = useCurrentBot();
  const cloudUsage = useCloudUsage();
  const currentCloudEnv = cloudUsage.data?.environments.find(
    (env) => env.environmentId === environmentId,
  );
  // Zero-wake rule (ADR-0030): browsing a Bot on a Hibernated or quota-exhausted Cloud environment must not open a live Relay stream.
  const avoidWakeFrame =
    currentBot.page &&
    currentCloudEnv !== undefined &&
    (currentCloudEnv.state !== "running" || Boolean(cloudUsage.data?.exhausted));
  useEffect(() => {
    if (!avoidWakeFrame && client.target.via === "relay") return client.retainRoute?.();
  }, [avoidWakeFrame, client]);
  const environment = useEnvironmentQuery("terminals", !avoidWakeFrame);
  const { collapsed: sidebarCollapsed, toggle: toggleSidebar } = useSidebarCollapsed();
  useShortcut("toggle-sidebar", toggleSidebar, { sidebarCollapsed });
  const { open: filesOpen, toggle: toggleFiles, setOpen: setFilesOpen } = useFilesRailOpen();
  useShortcut("toggle-files", toggleFiles);
  const [filesModel] = useState<FilesTreeModel>(() => createFilesTreeModel());
  useEffect(
    () =>
      webAccess.listen((scope, affected) => {
        const environments = scope.kind === "environment" ? [scope] : affected;
        for (const environment of environments)
          filesModel.clearEnvironment(remoteFilesScope(environment));
      }),
    [filesModel],
  );
  const peekState = useStore(chromeStore, ({ peek }) => peek);
  function setPeekState(
    next: WorkbenchPeekState | ((current: WorkbenchPeekState) => WorkbenchPeekState),
  ) {
    chromeStore.setState((state) => {
      const peek = typeof next === "function" ? next(state.peek) : next;
      return peek === state.peek ? state : { peek };
    });
  }
  const focusedTerminal = useFocusedTerminal();
  const windowScene = useWindowScene();
  const filePeekTarget = peekState.target?.kind === "file" ? peekState.target.target : null;
  function openFilePeek(target: FilePeekTarget): void {
    if (windowScene.snapshot().request?.intent.openInPlace) windowScene.cancel();
    setPeekState({ target: { kind: "file", target }, restoreFocus: true });
  }
  function closeFilePeek(restoreFocus = true): void {
    setPeekState((current) =>
      current.target?.kind === "file" ? { target: null, restoreFocus } : current,
    );
  }
  useRegisterFilePeekOpener(openFilePeek);
  const state = useStore(windowScene.store, ({ scene }) => scene);
  const request = state.request;
  const workbench = useWorkbench();
  // Environment query retains prior data when the computer is unreachable (disconnect or local core lost), so "had directory" matches what the main area shows.
  const data = environment.data;
  const directory = data?.kind === "directory" ? data.directory : undefined;
  const hostDaemonPresence = useHostDaemonPresence();
  const frameScopes = resolveConnectionScopes({
    local,
    desktop,
    hostDaemonServing: hostDaemonPresence.serving,
    transportScope: environment.transportScope,
    coreUnavailable: environment.coreUnavailable,
    directory,
  });
  const directoryOffline =
    frameScopes.transportLost || frameScopes.localCoreLost || frameScopes.remoteCoreLost;
  const requestedSpace =
    !currentBot.page && search.space && search.core
      ? { coreId: search.core, spaceId: search.space }
      : undefined;
  const resolved = useSelectedSpace(requestedSpace, directory, !directoryOffline);
  // Compute the default Space once when none is in the URL so sidebar highlight and main area show the same grouped Space (SIGO-195 review A7).
  const defaultLayouts = useQueries({
    queries: (directory?.cores ?? []).map((core) =>
      layoutQuery(client, core.coreId, !directoryOffline && layoutReadable("online", core.machine)),
    ),
  });
  const defaultSpace = defaultSpaceSelection(
    computerSpaces(
      directory?.cores ?? [],
      defaultLayouts.map(({ data: layout }) => layout),
    ),
    directory?.cores.some(({ coreId }) => coreId === search.core)
      ? search.core
      : directory?.cores[0]?.coreId,
  );
  const selectedSpace = resolved.space ?? defaultSpace;
  useInvalidSpaceRedirect(
    environmentId,
    requestedSpace?.spaceId,
    resolved.invalid && state.phase === "idle",
  );
  // Direct-entry targets in a new window (shared links or modified-click tabs) also go through window handoff once: focus the target terminal and select the linked tab.
  const entered = useRef(false);
  const cache = useQueryClient();
  const initialCore = initial && directory?.cores.find((core) => core.coreId === initial.coreId);
  const initialLive =
    initial?.kind === "workbench" &&
    requestedSpace?.spaceId === initial.spaceId &&
    requestedSpace.coreId === initial.coreId &&
    !!initialCore &&
    resolved.layoutKnown &&
    !resolved.invalid;
  useLayoutEffect(() => {
    if (!initial || !initialLive || entered.current || state.phase !== "idle") return;
    // Modified-click tabs may open in the background: wait until the page is visible before moving focus.
    function start() {
      if (!initial || document.hidden || entered.current) return;
      entered.current = true;
      const target = initial;
      void windowScene.open({
        resolve(signal, retry) {
          if (!retry) return target;
          return cache.fetchQuery(environmentQuery(client, host, "terminals")).then(() => {
            signal.throwIfAborted();
            return target;
          });
        },
        navigate: async () => {},
      });
    }
    start();
    document.addEventListener("visibilitychange", start);
    return () => document.removeEventListener("visibilitychange", start);
  }, [initial, initialLive, state.phase, windowScene, client, cache, host]);
  // Which computer is presented in place (selection store), falling back to the URL. Subscribe only to environmentId so switching Spaces or tabs does not rerender the frame.
  const { selection } = windowScene;
  const chosenEnvironment = useStore(selection.store, ({ choice }) => choice?.environmentId);
  const shownEnvironmentId = chosenEnvironment ?? environmentId;
  const terminalPeek = peekState.target?.kind === "terminal" ? peekState.target.reference : null;
  const peekClient = computerClient(workbench, terminalPeek?.environmentId ?? environmentId);
  const peekLayout = useQuery(layoutQuery(peekClient, terminalPeek?.coreId ?? "", !!terminalPeek));
  const terminalPeekVisible =
    terminalPeek !== null &&
    peekState.location === routedPeekLocation &&
    terminalPeek.environmentId === shownEnvironmentId &&
    !currentBot.page &&
    !legacyEntry &&
    terminalPeek.environmentId === directory?.environmentId;
  const pinnedPeek = Boolean(
    terminalPeek && locateTerminal(peekLayout.data?.value ?? null, terminalPeek.address, undefined),
  );
  const terminalPeekFocus = usePeekFocusRestore(
    terminalPeekVisible,
    peekState.target === null && peekState.restoreFocus,
  );
  const scratch = useScratchController({
    shownEnvironmentId,
    directoryOffline,
    disabled: currentBot.page || Boolean(legacyEntry),
  });
  const scratchVisible =
    scratch.state.open &&
    scratch.state.environmentId === shownEnvironmentId &&
    !currentBot.page &&
    !legacyEntry &&
    scratch.state.environmentId === directory?.environmentId;
  const { coreLost: scratchCoreLost, offline: scratchOffline } = resolveScratchConnectionState(
    frameScopes,
    Boolean(directory),
  );
  const scratchEntryContextValue =
    !currentBot.page && !legacyEntry
      ? {
          environmentId: shownEnvironmentId,
          availability: {
            open: scratchVisible,
            canSummon: scratch.canSummon,
            offline: scratchOffline,
            coreLost: scratchCoreLost,
          },
          directory,
          session: scratch.state.session,
          // Same `toggle-scratch` Command as the key and the native menu.
          onToggle: () => {
            runShortcut("toggle-scratch", stores);
          },
        }
      : null;

  function openTerminalPeek(reference: TerminalReference): boolean {
    const location = router.parseLocation(router.history.location);
    const [, params, route] = router.getMatchedRoutes(location.pathname);
    if (
      reference.environmentId !== params.environmentId ||
      route?.id !== "/computers/$environmentId"
    )
      return false;
    if (terminalPeek && sameTerminalReference(terminalPeek, reference)) {
      const sheet = stores.attachments.root?.querySelector<HTMLElement>(".terminal-peek");
      const input = sheet?.querySelector<HTMLElement>(".terminal-viewport textarea:not(:disabled)");
      (input ?? sheet)?.focus({ preventScroll: true });
      return true;
    }
    const position = workbenchPosition(stores);
    if (
      !terminalPeek &&
      focusedTerminal &&
      position?.environmentId === reference.environmentId &&
      focusedTerminal.environmentId === position.environmentId &&
      focusedTerminal.coreId === position.coreId &&
      focusedTerminal.paneId &&
      focusedTerminal.paneId === position.paneId
    ) {
      terminalPeekFocus.rememberFocusTarget(focusedTerminal);
    }
    setPeekState({
      target: { kind: "terminal", reference },
      restoreFocus: true,
      location: peekSceneKey(location),
    });
    return true;
  }

  function closeTerminalPeek(restoreFocus = true, expected?: TerminalReference): void {
    setPeekState((current) =>
      current.target?.kind === "terminal" &&
      (!expected || sameTerminalReference(current.target.reference, expected))
        ? { target: null, restoreFocus }
        : current,
    );
  }

  useLayoutEffect(() => {
    if (terminalPeek && !terminalPeekVisible && chromeStore.getState().peek === peekState) {
      chromeStore.setState({ peek: { target: null, restoreFocus: false } });
    }
  }, [terminalPeek, terminalPeekVisible, chromeStore, peekState]);

  // Mount another computer before its target scene is presented.
  const openingEnvironment =
    state.phase !== "idle" && request?.target ? request.target.environmentId : undefined;
  // Keep main-area layers mounted (ADR-0028): visited computers stay mounted for in-place return, while remote traffic is governed by the mount policy.
  const [mounted, setMounted] = useState<readonly string[]>(() => [environmentId]);
  const wanted = [environmentId, shownEnvironmentId, openingEnvironment].filter(
    (id): id is string => !!id && !mounted.includes(id),
  );
  if (wanted.length > 0) setMounted([...mounted, ...new Set(wanted)]);
  const isTrusted = data?.kind === "directory" || data?.kind === "devices";
  // Trusted devices (via Relay) see new-device notices across workbench pages; Local owner and desktop skip device proof and do not read this.
  const newDevices = useNewDevices(isTrusted && client.target.via === "relay");
  // Local owner (desktop and local browser) handles new devices and approval requests in Settings -> Account and devices, badged on the account entry.
  const deviceNotices = useDeviceNoticeCount();
  // Footer entries and badge: count trusted-device notices for Relay-opened computers and local notices otherwise; Add phone requires a local environment connection.
  const webNoticeCount = newDevices.data
    ? newDevices.data.approvals.length + newDevices.data.devices.length
    : 0;
  // The Inbox and Spaces sidebar is available after the computer is trusted.
  // Keep sidebar and footer on local workbenches (desktop and local browser) even when the local core or main computer is unreachable so Account, Settings, and other computers remain accessible,
  // unless the local credential itself was rejected (`local_unauthorized`).
  const sidebar = (directory ||
    ((desktop || local) && data?.kind !== "local_unauthorized") ||
    currentBot.page) && (
    <WorkbenchSidebar
      directory={directory}
      directoryError={directoryOffline}
      sidebarCollapsed={sidebarCollapsed}
      selectedSpace={
        !currentBot.page && selectedSpace ? { ...selectedSpace, environmentId } : undefined
      }
      selectedBotId={currentBot.page ? currentBot.botId : undefined}
      chrome={{
        noticeCount: client.target.via === "relay" ? webNoticeCount : deviceNotices,
        addPhone: localEnvironmentId !== undefined,
      }}
    />
  );
  // Persistent top-left and top-right toggle anchors stay pinned at fixed window coordinates across collapse/expand.
  const leftAnchor = sidebar ? (
    <SidebarAnchorControls collapsed={sidebarCollapsed} showPalette={!desktop} />
  ) : null;
  const rightAnchor =
    sidebar && !search.workspaces && (!currentBot.page || filesOpen) ? (
      <FilesRailToggleButton open={filesOpen} />
    ) : null;
  const filePanePinningEnabled = isFilePanePinningEnabled();
  function openTargetAsFilePane(
    target: FilePeekTarget,
    options?: OpenFilePaneOptions,
    knownKind?: "text" | "image" | "binary",
  ): void {
    const peekAtStart = chromeStore.getState().peek;
    const targetClient = computerClient(workbench, target.environmentId);
    const channelClient = getFilesChannelClient(targetClient);
    void pinFileTargetAsPane({
      target,
      environmentKey: environmentKey(targetClient.target),
      workbenchTarget: () => stores.layoutInteractionStore.getState().filePane,
      channelClient,
      queryClient: cache,
      knownKind,
      paneOptions: options,
      onPinned: () => {
        if (chromeStore.getState().peek === peekAtStart) closeFilePeek(false);
      },
    });
  }

  const filesRail = sidebar ? (
    <FilesRail
      open={filesOpen}
      keepMounted={true}
      onClose={() => setFilesOpen(false)}
      computerOffline={directoryOffline}
      computerName={directory?.name}
      model={filesModel}
      desktopBridge={desktopBridge}
      peekPath={filePeekTarget?.path ?? null}
      onPeekFile={openFilePeek}
      onOpenAsPane={filePanePinningEnabled ? (next) => openTargetAsFilePane(next) : undefined}
      onClosePeek={() => closeFilePeek()}
    />
  ) : null;
  const requiredUpdate = useRequiredDesktopUpdate();
  // Render the same outer wrapper with or without a sidebar so the main area keeps its tree position and does not remount when the sidebar appears.
  return (
    <TerminalPeekContext
      value={{
        active: terminalPeekVisible ? terminalPeek : null,
        open: openTerminalPeek,
        close: () => closeTerminalPeek(false),
      }}
    >
      <ScratchEntryContext value={scratchEntryContextValue}>
        <DeskShell
          sidebar={sidebar}
          sidebarCollapsed={sidebarCollapsed}
          banner={requiredUpdate ? <DesktopRequiredUpdateBanner /> : undefined}
          filesRail={filesRail}
          filesOpen={filesOpen}
          onFilesOpenChange={setFilesOpen}
          leftAnchor={leftAnchor}
          rightAnchor={rightAnchor}
        >
          {(import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") &&
            computerClient(workbench, shownEnvironmentId).target.via === "relay" && (
              <RelayTimingOverlay environmentId={shownEnvironmentId} />
            )}
          {mounted.map((id) => {
            const client = computerClient(workbench, id);
            const front = id === shownEnvironmentId;
            return (
              <WorkbenchContext
                key={environmentKey(client.target)}
                value={computerWorkbench(workbench, id)}
              >
                <ComputerSlot
                  request={
                    request?.target && request.target.environmentId === id ? request : undefined
                  }
                  // Derive from subscribed state (do not call blocksInput()): React Compiler caches method calls on a stable
                  // object reference, which would leave the source scene stuck in "source" after failure (blocking input and focus).
                  role={front ? (state.phase === "opening" ? "source" : "active") : "hidden"}
                  sidebar={Boolean(sidebar)}
                  sidebarCollapsed={sidebarCollapsed}
                  routed={id === environmentId}
                  bot={id === environmentId ? currentBot : NO_BOT}
                  selectedSpace={id === environmentId ? selectedSpace : undefined}
                  leading={null}
                  filesToggle={null}
                  terminalPeek={
                    front && terminalPeekVisible && terminalPeek ? (
                      <TerminalPeek
                        key={terminalTargetKey(terminalPeek)}
                        reference={terminalPeek}
                        directory={directory}
                        pinned={pinnedPeek}
                        sidebarCollapsed={sidebarCollapsed}
                        railOpen={Boolean(sidebar) && filesOpen}
                        onClose={(restoreFocus) => closeTerminalPeek(restoreFocus, terminalPeek)}
                        onConnectionEnd={environment.probe}
                      />
                    ) : null
                  }
                  scratchSheet={
                    <ScratchSheetPresence visible={front && scratchVisible}>
                      <ScratchSheet
                        key="scratch-sheet"
                        state={scratch.state}
                        directory={directory}
                        layout={{
                          sidebarCollapsed,
                          railOpen: Boolean(sidebar) && filesOpen,
                        }}
                        coreLost={scratchCoreLost}
                        actions={{
                          onClose: scratch.close,
                          onExited: scratch.handleExited,
                          onPromoted: scratch.forget,
                          onToggleZoom: scratch.toggleZoom,
                          onRetry: scratch.retry,
                          onConnectionEnd: environment.probe,
                        }}
                      />
                    </ScratchSheetPresence>
                  }
                />
              </WorkbenchContext>
            );
          })}
          {search.workspaces && (
            <WorkspacesView
              requested={search.workspaces}
              settings={search.workspaceSettings}
              resource={linkedWorkspaceResource(search)}
              tab={search.tab}
            />
          )}
          {legacyEntry && <Outlet />}
          {state.phase === "opening" && (
            <div
              className="fixed right-3 bottom-1 z-10 bg-surface-ground px-2 text-label text-fg"
              role="status"
            >
              Opening…
            </div>
          )}
          {state.phase === "failed" && request && (
            <div
              className="fixed right-3 bottom-1 z-10 bg-surface-ground px-2 text-label text-fg"
              role="alert"
              data-slot={legacyEntry ? "terminal-unavailable" : undefined}
            >
              {state.error}{" "}
              {legacyEntry && (
                <Link {...workbenchLink(environmentId)} replace>
                  Back to workbench
                </Link>
              )}{" "}
              <Button
                type="button"
                size="small"
                onClick={() => void windowScene.open(request.intent)}
              >
                Retry
              </Button>
            </div>
          )}
          <FilePeekOverlay
            target={filePeekTarget}
            restoreFocusOnClose={peekState.target === null && peekState.restoreFocus}
            model={filesModel}
            railOpen={Boolean(sidebar) && filesOpen}
            sidebarCollapsed={sidebarCollapsed}
            onSelectPath={(nextPath) =>
              setPeekState((current) =>
                current.target?.kind === "file"
                  ? {
                      target: {
                        kind: "file",
                        target: selectPeekPathFromRail(
                          current.target.target,
                          filesModel.getSnapshot(),
                          nextPath,
                          directory?.name,
                        ),
                      },
                      restoreFocus: true,
                    }
                  : current,
              )
            }
            onOpenAsPane={filePanePinningEnabled ? openTargetAsFilePane : undefined}
            onClose={() => closeFilePeek()}
          />
        </DeskShell>
      </ScratchEntryContext>
    </TerminalPeekContext>
  );
}

function peekSceneKey(location: { pathname: string; search: unknown; state: { tabId?: unknown } }) {
  const { core, space } = workbenchSearchSchema.parse(location.search);
  return JSON.stringify([location.pathname, core, space, location.state.tabId]);
}

type CurrentBot = ReturnType<typeof useCurrentBot>;
const NO_BOT: CurrentBot = { page: false, environmentId: undefined, botId: undefined };

/** Bot conversation opened by the URL (nested Bot route); `page` is false outside Bot pages. */
function useCurrentBot() {
  const botMatch = useMatch({ from: BOT_ROUTE, shouldThrow: false });
  const parsed = botMatch ? botFromParams(botMatch.params) : undefined;
  return {
    page: botMatch !== undefined,
    environmentId: parsed?.environmentId,
    botId: parsed?.botId,
  };
}

/** Main-area layer for one computer. The active layer sits in front while background layers stay mounted (ADR-0028) for in-place foregrounding. */
function ComputerSlot({
  request,
  role,
  sidebar,
  sidebarCollapsed,
  routed,
  bot,
  selectedSpace,
  leading,
  filesToggle,
  terminalPeek,
  scratchSheet,
}: {
  /** Open intent targeting this computer: fail here if this computer refuses or is unreachable. */
  request: WindowSceneRequest | undefined;
  role: "source" | "active" | "hidden";
  sidebar: boolean;
  sidebarCollapsed: boolean;
  /** Whether the URL currently points to this computer. */
  routed: boolean;
  bot: CurrentBot;
  selectedSpace: SpaceSelection | undefined;
  leading: ReactNode;
  filesToggle: ReactNode;
  terminalPeek: ReactNode;
  scratchSheet: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const scene = useWindowScene();
  const { client, environmentId: slotEnvId } = useWorkbench();
  const cloudUsage = useCloudUsage();
  const slotCloudEnv = cloudUsage.data?.environments.find((env) => env.environmentId === slotEnvId);
  const avoidWakeSlot =
    bot.page &&
    slotCloudEnv !== undefined &&
    (slotCloudEnv.state !== "running" || Boolean(cloudUsage.data?.exhausted));
  useEffect(() => {
    if ((request || role === "active") && !avoidWakeSlot && client.target.via === "relay")
      return client.retainRoute?.();
  }, [request, role, avoidWakeSlot, client]);
  const environment = useEnvironmentQuery("terminals", !avoidWakeSlot);
  const trusted = environment.data?.kind === "directory" || environment.data?.kind === "devices";
  const newDevices = useNewDevices(
    trusted && (role !== "hidden" || Boolean(request)) && client.target.via === "relay",
  );
  const refused = Boolean(environment.data && !trusted);
  const directory = environment.data?.kind === "directory" ? environment.data.directory : undefined;
  const targetCoreId = request?.target?.coreId;
  const missingCore =
    targetCoreId !== undefined &&
    directory !== undefined &&
    !directory.cores.some((core) => core.coreId === targetCoreId);
  useLayoutEffect(() => {
    if (!request || !scene.isCurrent(request)) return;
    if (refused || (environment.isError && !environment.isFetching))
      scene.fail(
        request,
        refused
          ? "Lost access to the target computer."
          : "Could not reach the target computer. Please try again.",
      );
    else if (missingCore && !environment.isFetching)
      scene.fail(request, "Target core is offline. Please try again.");
  }, [request, refused, missingCore, environment.isError, environment.isFetching, scene]);
  // Return focus to this layer's terminal when an open elsewhere is cancelled or fails.
  const lastRole = useRef(role);
  useLayoutEffect(() => {
    if (lastRole.current === "source" && role === "active" && root.current) {
      const peek = root.current.querySelector<HTMLElement>(".terminal-peek");
      if (peek && !peek.querySelector(".terminal-viewport textarea:not([inert])")) {
        peek.focus({ preventScroll: true });
      } else {
        focusScene(peek ?? root.current);
      }
    }
    lastRole.current = role;
  }, [role]);
  return (
    <WindowSceneRole value={role}>
      <div
        ref={root}
        className="window-scene-slot"
        data-scene-role={role}
        data-scene-handoff={!!request || undefined}
        inert={role === "hidden"}
        aria-hidden={role === "hidden" || undefined}
      >
        <ComputerMain
          environment={environment}
          openingWorkbench={request?.target?.kind === "workbench"}
          sidebar={sidebar}
          sidebarCollapsed={sidebarCollapsed}
          routed={routed}
          bot={bot}
          selectedSpace={selectedSpace}
          newDevices={newDevices}
          leading={leading}
          filesToggle={filesToggle}
          terminalPeek={terminalPeek}
          scratchSheet={scratchSheet}
        />
      </div>
    </WindowSceneRole>
  );
}

/** Main area for one computer: owns connection, authorization, disconnect, and reconnect state, remounted by key per computer. */
function ComputerMain({
  environment,
  openingWorkbench,
  sidebar: hasSidebar,
  sidebarCollapsed,
  routed,
  bot,
  selectedSpace,
  newDevices,
  leading,
  filesToggle,
  terminalPeek,
  scratchSheet,
}: {
  environment: ReturnType<typeof useEnvironmentQuery>;
  /** Whether a window-scene handoff is currently opening a Space on this computer (mounts Workbench ahead of URL commit). */
  openingWorkbench: boolean;
  /** Whether the outer frame renders a sidebar: with a sidebar, the main area splits into tab bar, pane stage, and status bar per the Main board. */
  sidebar: boolean;
  sidebarCollapsed: boolean;
  /** Whether the URL points to this computer. */
  routed: boolean;
  /** Bot conversation opened by the URL (only for the routed computer). */
  bot: CurrentBot;
  selectedSpace: { coreId: string; spaceId: string } | undefined;
  newDevices: ReturnType<typeof useNewDevices>;
  /** Leftmost slot of the tab bar (expand button when the sidebar is collapsed). */
  leading: ReactNode;
  /** Rightmost toggle button for opening the Files rail when closed (DeskShell board). */
  filesToggle: ReactNode;
  terminalPeek: ReactNode;
  scratchSheet: ReactNode;
}) {
  const { host, environmentId, local, client } = useWorkbench();
  const desktop = host;
  const navigate = useNavigate();
  const localCoreQuery = useLocalCore();
  const { authorize, logout } = useEnvironmentActions("terminals");
  const { confirm, revoke, approve, deny } = useDeviceActions();
  const scene = useWindowScene();
  const { selection } = scene;
  const chosenHere = useStore(
    selection.store,
    ({ choice }) => choice?.environmentId === environmentId,
  );
  const botPage = routed && bot.page && !chosenHere;
  // Navigating to a Bot conversation route (via sidebar Link, NewBotDialog, Cmd+K, or Back/Forward)
  // yields any prior in-place workbench selection to the URL.
  useLayoutEffect(() => {
    if (routed && bot.page && !selection.navigating) selection.clear();
  }, [routed, bot.page, bot.botId, selection]);
  // Retain the last directory and keep the scene mounted throughout an interruption.
  const hostDaemonPresence = useHostDaemonPresence();
  const existingDirectory =
    environment.data?.kind === "directory" ? environment.data.directory : undefined;
  const scopes = resolveConnectionScopes({
    local,
    desktop,
    hostDaemonServing: hostDaemonPresence.serving,
    transportScope: environment.transportScope,
    coreUnavailable: environment.coreUnavailable,
    directory: existingDirectory,
  });
  const localCore = local;
  const desktopComputer = desktop && !local;
  const result =
    !environment.isError || localCore || (existingDirectory && scopes.transportLost)
      ? environment.data
      : undefined;
  const localCoreMissing = localCore && scopes.localCoreLost && !result;
  const anyCoreLost = scopes.localCoreLost || scopes.remoteCoreLost;
  const environmentInterrupted =
    (scopes.transportLost || anyCoreLost) && Boolean(existingDirectory);
  const [interruptedPanes, setInterruptedPanes] = useState<ReadonlyMap<string, PaneInterruption>>(
    () => new Map(),
  );
  const reportInterruption = useCallback(
    (id: string, interruption: PaneInterruption | undefined) => {
      setInterruptedPanes((current) => {
        if (!interruption && !current.has(id)) return current;
        const next = new Map(current);
        if (interruption) next.set(id, interruption);
        else next.delete(id);
        return next;
      });
    },
    [],
  );
  const notice = useConnectionNotice(
    environmentInterrupted || interruptedPanes.size > 0,
    existingDirectory?.coreStatus?.lastErrorCode === "identity_changed" ||
      (!environmentInterrupted && [...interruptedPanes.values()].some((pane) => pane.failed)),
  );
  const showConnectionNotice = notice === "reconnecting" || notice === "warning";
  const lastFrameAtRef = useRef<number | null>(null);
  const [lostFrameAt, setLostFrameAt] = useState<number | null>(null);
  const directorySyncedAt =
    result?.kind === "directory" ? (result.directory.coreStatus?.lastSyncedAt ?? null) : null;
  useEffect(() => {
    if (anyCoreLost) {
      setLostFrameAt(
        lastFrameAtRef.current ?? directorySyncedAt ?? (environment.dataUpdatedAt || null),
      );
    } else {
      setLostFrameAt(null);
    }
  }, [anyCoreLost, directorySyncedAt, environment.dataUpdatedAt]);
  function reportFrame(at: number) {
    lastFrameAtRef.current = at;
  }
  // When desktop views another computer, show its name from Account "My computers" (matching the sidebar group header) in the disconnect bar rather than its reported hostname.
  const listed = useDesktopEnvironments(desktopComputer).data?.environments;
  const listedName = listed?.find(({ id }) => id === environmentId)?.name;
  const activeCoreStatus = result?.kind === "directory" ? result.directory.coreStatus : undefined;
  const reconnect = useCoreReconnect({
    lost: anyCoreLost,
    coreStatus: activeCoreStatus,
    fallbackAttempt: environment.retryAttempt,
    fallbackNextRetryAt: environment.nextRetryAt,
    onRetry: environment.refetch,
  });
  // Terminal data channels run through Host daemon (ADR-0028): when Host daemon restarts, local panes (desktop and local browser) increment recoveries to reattach.
  // A remote computer's dropped transport is not counted: its data channels remount themselves and keep the old screen meanwhile,
  // whereas rotating the Pane key would throw that screen away (SIGO-354).
  const recoveries = reconnect.snapshot.recoveries + (localCore ? hostDaemonPresence.restarts : 0);
  const isTrusted = result?.kind === "directory" || result?.kind === "devices";
  const refusal = authorize.isError ? remoteRefusal(authorize.error) : undefined;

  const role = use(WindowSceneRole);
  const deskShellElement = useDeskShellElement();
  let errorText = "";
  if (authorize.isError)
    errorText = refusal
      ? REFUSALS[refusal]
      : "Connection failed. Make sure the computer is online and try again.";
  if (logout.isError) errorText = "Could not sign out. Please try again.";
  const update =
    environment.error instanceof EnvironmentUpdateRequired ? environment.error : undefined;
  const showDaemonUpdateCard = update?.action === "update_daemon" && (!local || desktop);
  if (update && !showDaemonUpdateCard) {
    errorText =
      update.action === "update_client" && !desktop
        ? "Reload this page to get the latest version of Sigo."
        : update.message;
  }

  const workbenchPage = result?.kind === "directory" && !botPage;
  // Once visited, keep the workbench mounted when opening a Bot conversation.
  const workbenchWanted = result?.kind === "directory" && (workbenchPage || openingWorkbench);
  const [workbenchMounted, setWorkbenchMounted] = useState(workbenchWanted);
  if (workbenchWanted && !workbenchMounted) setWorkbenchMounted(true);
  else if (result?.kind !== "directory" && workbenchMounted) setWorkbenchMounted(false);
  const mainChildren = (
    <>
      {environment.offlineSnapshotAt !== undefined && (
        <Alert data-slot="offline-snapshot" role="status">
          <AlertDescription>Showing last known state. This snapshot is not live.</AlertDescription>
        </Alert>
      )}
      {environment.isPending && (
        <div role="status" className="flex items-center gap-3">
          <Skeleton className="h-4 w-48" />
          <span className="sr-only">
            {local ? "Looking for local core…" : "Verifying this browser…"}
          </span>
        </div>
      )}
      {errorText && (
        <Alert variant="destructive">
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      )}
      {showDaemonUpdateCard && (
        <Card asChild>
          <section aria-labelledby="update-computer-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="update-computer-heading">Update this computer</h1>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p>
                On this computer, update Sigo Desktop. For a command-line installation, run{" "}
                <code>sigo update</code> and restart the Computer service. If the service still runs
                the old version, install the latest signed Sigo package locally and start the
                service again.
              </p>
            </CardContent>
          </section>
        </Card>
      )}
      {!update && !localCore && environment.isError && !result && (
        <Card asChild>
          <section aria-labelledby="unavailable-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="unavailable-heading">Could not reach this computer</h1>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Alert variant="destructive">
                <AlertDescription>
                  Make sure this computer is online, then try again.
                </AlertDescription>
              </Alert>
              <Button
                type="button"
                variant="primary"
                disabled={environment.isFetching}
                onClick={() => void environment.refetch()}
              >
                Retry
              </Button>
            </CardContent>
          </section>
        </Card>
      )}
      {result?.kind === "approval" && (
        <WaitingForApproval
          environmentName={result.environmentName}
          deviceName={(client.connection?.label() ?? browserDeviceLabel()).name}
          waiting={result.waiting}
          now={environment.dataUpdatedAt}
          cancelling={logout.isPending}
          onCancel={() => logout.mutate()}
        />
      )}
      {isTrusted && newDevices.data && (
        <ApprovalRequests
          requests={newDevices.data.approvals}
          now={newDevices.dataUpdatedAt}
          pending={approve.isPending || deny.isPending}
          failed={approve.isError || deny.isError}
          onApprove={(deviceId) => approve.mutate(deviceId)}
          onDeny={(deviceId) => deny.mutate(deviceId)}
        />
      )}
      {isTrusted && newDevices.data && (
        <NewDeviceNotices
          devices={newDevices.data.devices}
          pending={confirm.isPending || revoke.isPending}
          failed={confirm.isError || revoke.isError}
          onConfirm={(deviceId) => confirm.mutate(deviceId)}
          onRevoke={(deviceId) => revoke.mutate(deviceId)}
        />
      )}
      {!desktop && (result?.kind === "disconnected" || result?.kind === "refused") && (
        <Card asChild>
          <section aria-labelledby="remote-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="remote-heading">
                  {result.kind === "disconnected"
                    ? "Signed out of this computer"
                    : result.reason === "approval_denied"
                      ? "Access denied"
                      : "Could not open this computer"}
                </h1>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col items-start gap-3">
              {result.kind === "refused" && (
                <Alert variant="destructive">
                  <AlertDescription>{REFUSALS[result.reason]}</AlertDescription>
                </Alert>
              )}
              <Button
                type="button"
                variant="primary"
                disabled={authorize.isPending}
                onClick={() => authorize.mutate()}
              >
                Reconnect
              </Button>
              {/* Browser has no sidebar here: offer a link back to My computers. */}
              <Link
                to="/"
                className={cn(buttonVariants({ variant: "secondary" }), "text-fg! no-underline")}
              >
                Back to My computers
              </Link>
            </CardContent>
          </section>
        </Card>
      )}
      {result?.kind === "local_unauthorized" && (
        <Card asChild>
          <section aria-labelledby="local-owner-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="local-owner-heading">Reopen local workbench</h1>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Alert>
                <AlertDescription>
                  This page&apos;s local credential is no longer valid. Run{" "}
                  {devInstance ? "pnpm dev:open" : "sigo open"} on this computer to open a fresh
                  URL.
                </AlertDescription>
              </Alert>
            </CardContent>
          </section>
        </Card>
      )}
    </>
  );
  const content = <main className={hasSidebar ? "workbench" : undefined}>{mainChildren}</main>;

  const resolvedComputerName =
    listedName || (result?.kind === "directory" ? result.directory.name : "") || undefined;
  if (!hasSidebar) return content;
  return (
    <CoreLinkContext
      value={{
        lost: scopes.pausesPanes,
        recoveries,
        reportFrame,
        probeEnvironment: environment.probe,
        computerName: resolvedComputerName,
        environmentInterrupted,
        showConnectionNotice,
        reportInterruption,
      }}
    >
      {result?.kind === "directory" && workbenchMounted && (
        <WorkbenchLayer
          hidden={!workbenchPage}
          connectionNotice={notice}
          dimPanes={showConnectionNotice && environmentInterrupted}
        >
          <WindowSceneRole value={workbenchPage ? role : "hidden"}>
            <WorkbenchArea
              directory={result.directory}
              computerActive={local || role !== "hidden" || openingWorkbench}
              selectedSpace={selectedSpace}
              sidebarCollapsed={sidebarCollapsed}
              refreshTerminals={environment.refetch}
              leading={workbenchPage ? leading : null}
              filesToggle={workbenchPage ? filesToggle : null}
              notices={workbenchPage ? content : null}
            />
          </WindowSceneRole>
        </WorkbenchLayer>
      )}
      {botPage && bot.botId && (
        <WorkbenchLayer hidden={false}>
          <BotChatView environmentId={environmentId} botId={bot.botId} leading={leading} />
        </WorkbenchLayer>
      )}
      {!workbenchPage && !botPage && (
        <>
          <section className="workbench-tabs" aria-label="Tab bar">
            {leading}
            <div className="workbench-tabs-fill" />
            <WorkbenchTabStatus
              directory={result?.kind === "directory" ? result.directory : undefined}
            />
            {filesToggle}
            <ScratchEntrySlot />
          </section>
          <div className="workbench-panes">
            {content}
            {localCoreMissing && (
              <EmptyWorkArea
                kind="noCore"
                primaryDisabled={environment.isFetching || localCoreQuery.isFetching}
                onPrimary={() => {
                  void environment.refetch();
                  void localCoreQuery.refetch();
                }}
                onSecondary={() => void navigate(settingsLink("general"))}
              />
            )}
          </div>
        </>
      )}
      {terminalPeek}
      {scratchSheet}
      {showConnectionNotice &&
        !botPage &&
        role === "active" &&
        (() => {
          const overlay = (
            <div className="workbench-core-lost-layer">
              {notice === "warning" && scopes.localCoreLost ? (
                <DesktopCoreLost
                  reconnect={reconnect.snapshot}
                  retrying={environment.isFetching}
                  hasFrame={Boolean(existingDirectory)}
                  lastFrameAt={lostFrameAt}
                  onRetry={reconnect.retryNow}
                />
              ) : (
                <WorkbenchConnectionBanner
                  warning={notice === "warning"}
                  scope={
                    scopes.transportLost
                      ? "client_transport"
                      : anyCoreLost
                        ? "local_core"
                        : "pane_stream"
                  }
                  retrying={environmentInterrupted && environment.isFetching}
                  onRetry={() => {
                    if (environmentInterrupted) reconnect.retryNow();
                    else for (const pane of interruptedPanes.values()) pane.retry();
                  }}
                />
              )}
            </div>
          );
          return deskShellElement ? createPortal(overlay, deskShellElement) : overlay;
        })()}
    </CoreLinkContext>
  );
}

/**
 * Page for `/computers/$environmentId`: either the local workbench (desktop or local browser) or a computer opened via Relay.
 * Workbench identity comes from the outer WorkbenchContext; Settings is a modal overlaid on the workbench (`settings` in URL search).
 */
export function WorkbenchPage(props: WorkbenchPageProps) {
  return <WorkbenchFrame {...props} />;
}
