import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { useConnectionNotice } from "@sigo/environment/headless";
import { useStore } from "@sigo/state/react";
import { useNavigate } from "@tanstack/react-router";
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

import { BotChatView } from "../bots/bot-chat-view.tsx";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { DesktopCoreLost } from "../desktop/desktop-core-lost.tsx";
import { useDesktopEnvironments } from "../desktop/use-desktop.ts";
import { useHostDaemonPresence } from "../desktop/use-host-daemon-restarts.ts";
import { useDeviceActions, useNewDevices } from "../devices/use-devices.ts";
import { remoteRefusal } from "../environment/remote-access.ts";
import { useEnvironmentActions, useEnvironmentQuery } from "../environment/use-environment.ts";
import { useLocalCore } from "../environment/use-local-environment.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { WorkbenchConnectionBanner } from "./connection-banners.tsx";
import { resolveConnectionScopes } from "./connection-scopes.ts";
import { CoreLinkContext, useCoreReconnect, type PaneInterruption } from "./core-link.ts";
import { useDeskShellElement } from "./desk-shell.tsx";
import { EmptyWorkArea } from "./empty-work-area.tsx";
import { ScratchEntrySlot } from "./scratch/scratch-entry.tsx";
import type { SpaceSelection } from "./space-selection.ts";
import {
  focusScene,
  useWindowScene,
  WindowSceneRole,
  type WindowSceneRequest,
} from "./window-scene.ts";
import { ComputerNotices } from "./workbench-computer-notices.tsx";
import { useWorkbench } from "./workbench-context.ts";
import { REFUSALS, type CurrentBot } from "./workbench-frame-route.ts";
import { WorkbenchArea, WorkbenchLayer } from "./workbench-layout.tsx";
import { WorkbenchTabStatus } from "./workbench-status.tsx";

/** Main-area layer for one computer. The active layer sits in front while background layers stay mounted (ADR-0028) for in-place foregrounding. */
export function ComputerSlot({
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
  const environment = useEnvironmentQuery("terminals", !avoidWakeSlot);
  const trusted = environment.data?.kind === "directory" || environment.data?.kind === "devices";
  const newDevices = useNewDevices(trusted && client.target.via === "relay");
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
  const localQuery = useLocalCore();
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
  const desktopComputer = desktop && !local;
  const result =
    !environment.isError || local || (existingDirectory && scopes.transportLost)
      ? environment.data
      : undefined;
  const localMissing = local && scopes.localCoreLost && !result;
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
  const recoveries = reconnect.snapshot.recoveries + (local ? hostDaemonPresence.restarts : 0);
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
  if (update) {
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
    <ComputerNotices
      environment={environment}
      local={local}
      localCore={local}
      result={result}
      update={update}
      errorText={errorText}
      isTrusted={isTrusted}
      newDevices={newDevices}
      desktop={desktop}
      client={client}
      logout={logout}
      authorize={authorize}
      approve={approve}
      deny={deny}
      confirm={confirm}
      revoke={revoke}
    />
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
            {localMissing && (
              <EmptyWorkArea
                kind="noCore"
                primaryDisabled={environment.isFetching || localQuery.isFetching}
                onPrimary={() => {
                  void environment.refetch();
                  void localQuery.refetch();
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
