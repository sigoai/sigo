import type { TerminalDirectory } from "@sigo/terminals/contract";
import { Link, Outlet } from "@tanstack/react-router";

import { Button } from "../../ui/index.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentQuery } from "../environment/use-environment.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { linkedWorkspaceResource } from "../workspaces/workspaces-links.ts";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import { TerminalPeek } from "./peek/terminal-peek.tsx";
import { ScratchSheet, ScratchSheetPresence } from "./scratch/scratch-sheet.tsx";
import type { useScratchController } from "./scratch/use-scratch-controller.ts";
import { terminalTargetKey } from "./terminal-pane-targets.ts";
import type { useWindowScene, WindowSceneRequest } from "./window-scene.ts";
import { ComputerSlot } from "./workbench-computer-main.tsx";
import { WorkbenchContext, computerWorkbench, type useWorkbench } from "./workbench-context.ts";
import { NO_BOT } from "./workbench-frame-route.ts";
import { workbenchLink, type WorkbenchSearch } from "./workbench-links.ts";

// Main-area layers of the workbench frame: one WindowScene slot per mounted computer plus overlays.

interface FrameMainProps {
  mounted: readonly string[];
  workbench: ReturnType<typeof useWorkbench>;
  request: WindowSceneRequest | undefined;
  sceneState: { phase: string; error?: string };
  shownEnvironmentId: string;
  environmentId: string;
  currentBot: { page: boolean; environmentId: string | undefined; botId: string | undefined };
  selectedSpace: { coreId: string; spaceId: string } | undefined;
  terminalPeekVisible: boolean;
  terminalPeek: { environmentId: string; coreId: string; terminalId: string } | null;
  pinnedPeek: boolean;
  directory: TerminalDirectory | undefined;
  sidebarOpen: boolean;
  rightRailOpen: boolean;
  sidebarCollapsed: boolean;
  scratch: ReturnType<typeof useScratchController>;
  scratchVisible: boolean;
  scratchCoreLost: boolean;
  environment: ReturnType<typeof useEnvironmentQuery>;
  legacyEntry: boolean;
  search: WorkbenchSearch;
  windowScene: ReturnType<typeof useWindowScene>;
  closeTerminalPeek: (
    restoreFocus?: boolean,
    expected?: { environmentId: string; coreId: string; terminalId: string },
  ) => void;
}

export function WorkbenchFrameMain(props: FrameMainProps) {
  const {
    mounted,
    workbench,
    request,
    sceneState,
    shownEnvironmentId,
    environmentId,
    currentBot,
    selectedSpace,
    terminalPeekVisible,
    terminalPeek,
    pinnedPeek,
    directory,
    sidebarOpen,
    rightRailOpen,
    sidebarCollapsed,
    scratch,
    scratchVisible,
    scratchCoreLost,
    environment,
    legacyEntry,
    search,
    closeTerminalPeek,
    windowScene,
  } = props;
  const state = sceneState;
  const sidebar = sidebarOpen;
  return (
    <>
      {mounted.map((id) => {
        const client = computerClient(workbench, id);
        const front = id === shownEnvironmentId;
        return (
          <WorkbenchContext
            key={environmentKey(client.target)}
            value={computerWorkbench(workbench, id)}
          >
            <ComputerSlot
              request={request?.target && request.target.environmentId === id ? request : undefined}
              // Derive from subscribed state (do not call blocksInput()): React Compiler caches method calls on a stable
              // object reference, which would leave the source scene stuck in "source" after failure (blocking input and focus).
              role={front ? (state.phase === "opening" ? "source" : "active") : "hidden"}
              sidebar={sidebar}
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
                    railOpen={rightRailOpen}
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
                      railOpen: rightRailOpen,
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
      {search.explainers && (
        <ExplainersView requested={search.explainers} followUpId={search.followUp} />
      )}
      {!search.explainers && search.workspaces && (
        <WorkspacesView
          requested={search.workspaces}
          settings={search.workspaceSettings}
          resource={linkedWorkspaceResource(search)}
          tab={search.tab}
          sharedExplainer={search.sharedExplainer}
          taskLabel={search.taskLabel}
          taskStatus={search.taskStatus}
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
          <Button type="button" size="small" onClick={() => void windowScene.open(request.intent)}>
            Retry
          </Button>
        </div>
      )}
    </>
  );
}
