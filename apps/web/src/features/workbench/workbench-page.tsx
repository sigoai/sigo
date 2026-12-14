import { createFilesTreeModel, type FilesTreeModel } from "@sigo/files/client";
import { useStore } from "@sigo/state/react";
import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useMatch, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useCloudUsage } from "../cloud/cloud-api.ts";
import {
  DesktopRequiredUpdateBanner,
  useRequiredDesktopUpdate,
} from "../desktop/desktop-update-prompts.tsx";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useHostDaemonPresence } from "../desktop/use-host-daemon-restarts.ts";
import { useDeviceNoticeCount } from "../devices/desktop-devices.tsx";
import { useNewDevices } from "../devices/use-devices.ts";
import { computerClient } from "../environment/environment-api.ts";
import { RelayTimingOverlay } from "../environment/relay-timing-overlay.tsx";
import { environmentQuery, useEnvironmentQuery } from "../environment/use-environment.ts";
import {
  isFilePanePinningEnabled,
  useRegisterFilePeekOpener,
  type OpenFilePaneOptions,
} from "../files/file-pane-requests.ts";
import type { FilePeekTarget } from "../files/file-peek-state.ts";
import { useFilesRailOpen } from "../files/files-rail-state.ts";
import { FilesRail } from "../files/files-rail.tsx";
import { locateTerminal } from "../inbox/use-inbox-navigation.ts";
import { remoteFilesScope, webAccess } from "../security/access-scopes.ts";
import { TERMINAL_ROUTE } from "../terminals/terminal-links.ts";
import { computerSpaces } from "./computer-spaces.ts";
import { resolveConnectionScopes } from "./connection-scopes.ts";
import { DeskShell } from "./desk-shell.tsx";
import { useFocusedTerminal } from "./focused-terminal.ts";
import { layoutQuery } from "./layout-api.ts";
import { layoutReadable } from "./layout-status.ts";
import { TerminalPeekContext } from "./peek/terminal-peek-context.ts";
import { usePeekFocusRestore } from "./peek/use-peek-focus-restore.ts";
import { scratchEntryValue } from "./scratch/scratch-entry-value.ts";
import { ScratchEntryContext } from "./scratch/scratch-entry.tsx";
import { resolveScratchConnectionState } from "./scratch/scratch-state.ts";
import { useScratchController } from "./scratch/use-scratch-controller.ts";
import { runShortcut, useShortcut } from "./shortcuts.ts";
import { defaultSpaceSelection } from "./space-selection.ts";
import { useWindowScene, type WindowSceneTarget } from "./window-scene.ts";
import { useSidebarCollapsed } from "./workbench-chrome.tsx";
import { useWorkbench } from "./workbench-context.ts";
import { frameChrome } from "./workbench-frame-chrome.tsx";
import { openFilePaneAsWorkbenchPane } from "./workbench-frame-file-pane.ts";
import { useFilePeek } from "./workbench-frame-file-peek-state.ts";
import { WorkbenchFilePeek } from "./workbench-frame-file-peek.tsx";
import { WorkbenchFrameMain } from "./workbench-frame-main.tsx";
import {
  peekSceneKey,
  useCurrentBot,
  useInvalidSpaceRedirect,
  useReconcileTerminalPeek,
  useSelectedSpace,
} from "./workbench-frame-route.ts";
import type { WorkbenchSearch } from "./workbench-links.ts";
import { workbenchPosition } from "./workbench-position.ts";
import { useWorkbenchStores } from "./workbench-stores.tsx";

/**
 * Workbench outer frame: sidebar, shortcuts, and sidebar collapsed state. Switching computers (Inbox, Cmd+K, Cmd+J, history back/forward)
 * keeps the frame mounted so sidebar section collapse, Inbox focus, and per-computer Inbox streams persist; the main area mounts one layer per computer so connection states stay isolated.
 * Environment queries are keyed by environment identity, so the frame and main area read the same directory.
 */
interface WorkbenchPageProps {
  search: WorkbenchSearch;
  initial: WindowSceneTarget | undefined;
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
  const peekLocationWithoutTab = useLocation({
    select: (location) => peekSceneKey(location, false),
  });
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
  // Files is the right rail of Spaces only; Bots and Workspaces hide it without forgetting the saved choice (ADR-0071).
  const filesSurface = !currentBot.page && search.workspaces === undefined;
  useShortcut("toggle-files", toggleFiles, { available: filesSurface });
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
  const focusedTerminal = useFocusedTerminal();
  const windowScene = useWindowScene();
  const { peekState, setPeekState, filePeekTarget, openFilePeek, closeFilePeek } = useFilePeek(
    chromeStore,
    windowScene,
  );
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
    (peekState.location === routedPeekLocation || peekState.location === peekLocationWithoutTab) &&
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
  const scratchEntryContextValue = scratchEntryValue({
    enabled: !currentBot.page && !legacyEntry,
    environmentId: shownEnvironmentId,
    visible: scratchVisible,
    canSummon: scratch.canSummon,
    offline: scratchOffline,
    coreLost: scratchCoreLost,
    directory,
    session: scratch.state.session,
    onToggle: () => {
      runShortcut("toggle-scratch", stores);
    },
  });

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

  useReconcileTerminalPeek(chromeStore, peekState, terminalPeekVisible, routedPeekLocation);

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
  // Local owner (desktop and local browser) handles new devices and approval requests in Settings -> Account and devices, badged on the Settings entry and Settings Account card.
  const deviceNotices = useDeviceNoticeCount();
  // Footer entries and badge: count trusted-device notices for Relay-opened computers and local notices otherwise; Add phone requires a local environment connection.
  const webNoticeCount = newDevices.data
    ? newDevices.data.approvals.length + newDevices.data.devices.length
    : 0;
  // The Inbox and Spaces sidebar is available after the computer is trusted.
  // Keep sidebar and footer on local workbenches (desktop and local browser) even when the local core or main computer is unreachable so Account, Settings, and other computers remain accessible,
  // unless the local credential itself was rejected (`local_unauthorized`).
  const { sidebar, leftAnchor, rightAnchor } = frameChrome({
    directory,
    directoryOffline,
    sidebarCollapsed,
    selectedSpace,
    environmentId,
    currentBot,
    filesOpen,
    filesSurface,
    noticeCount: client.target.via === "relay" ? webNoticeCount : deviceNotices,
    addPhone: localEnvironmentId !== undefined,
    desktop,
    localEnvironment: local,
    unauthorized: data?.kind === "local_unauthorized",
  });
  const filesShown = Boolean(sidebar) && filesSurface && filesOpen;
  const filePanePinningEnabled = isFilePanePinningEnabled();
  const openTargetAsFilePane = (target: FilePeekTarget, options?: OpenFilePaneOptions) =>
    openFilePaneAsWorkbenchPane({
      target,
      chromeStore,
      workbench,
      desktopBridge,
      stores,
      cache,
      closeFilePeek,
      ...(options && { options }),
    });

  const filesRail = sidebar ? (
    <FilesRail
      open={filesShown}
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
          filesOpen={filesShown}
          onFilesOpenChange={setFilesOpen}
          leftAnchor={leftAnchor}
          rightAnchor={rightAnchor}
        >
          {(import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") &&
            computerClient(workbench, shownEnvironmentId).target.via === "relay" && (
              <RelayTimingOverlay environmentId={shownEnvironmentId} />
            )}
          <WorkbenchFrameMain
            mounted={mounted}
            workbench={workbench}
            request={request}
            sceneState={state}
            shownEnvironmentId={shownEnvironmentId}
            environmentId={environmentId}
            currentBot={currentBot}
            selectedSpace={selectedSpace}
            terminalPeekVisible={terminalPeekVisible}
            terminalPeek={terminalPeek}
            pinnedPeek={pinnedPeek}
            directory={directory}
            sidebarOpen={Boolean(sidebar)}
            filesOpen={filesShown}
            sidebarCollapsed={sidebarCollapsed}
            scratch={scratch}
            scratchVisible={scratchVisible}
            scratchCoreLost={scratchCoreLost}
            environment={environment}
            legacyEntry={Boolean(legacyEntry)}
            search={search}
            windowScene={windowScene}
            closeTerminalPeek={closeTerminalPeek}
          />
          <WorkbenchFilePeek
            target={filePeekTarget}
            peekState={peekState}
            model={filesModel}
            railOpen={filesShown}
            sidebarCollapsed={sidebarCollapsed}
            directoryName={directory?.name}
            filePanePinningEnabled={filePanePinningEnabled}
            onOpenAsPane={openTargetAsFilePane}
            onClose={() => closeFilePeek()}
            setPeekState={setPeekState}
          />
        </DeskShell>
      </ScratchEntryContext>
    </TerminalPeekContext>
  );
}

/**
 * Page for `/computers/$environmentId`: either the local workbench (desktop or local browser) or a computer opened via Relay.
 * Workbench identity comes from the outer WorkbenchContext; Settings is a modal overlaid on the workbench (`settings` in URL search).
 */
export function WorkbenchPage(props: WorkbenchPageProps) {
  return <WorkbenchFrame {...props} />;
}
