import { useStore } from "@sigo/state/react";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { useNavigate } from "@tanstack/react-router";
import { use, type ReactNode } from "react";

import { useLocalCore } from "../environment/use-local-environment.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { EmptyWorkArea } from "./empty-work-area.tsx";
import { ScratchEntrySlot } from "./scratch/scratch-entry.tsx";
import { useWindowScene, WindowSceneRole } from "./window-scene.ts";
import { WorkbenchAreaFrame } from "./workbench-area-frame.tsx";
import { useWorkbench } from "./workbench-context.ts";
import { CoreWorkbenchArea } from "./workbench-layout-core.tsx";
import { WorkbenchTabStatus } from "./workbench-status.tsx";

export function WorkbenchArea({
  directory,
  computerActive,
  selectedSpace,
  sidebarCollapsed = false,
  refreshTerminals,
  leading,
  filesToggle,
  notices,
}: {
  directory: TerminalDirectory;
  computerActive: boolean;
  /** Space selected in sidebar Spaces (the `space` URL param); defaults to the first Space of the first core. */
  selectedSpace: { coreId: string; spaceId: string } | undefined;
  /** Whether the sidebar is collapsed; shows the Space tile and name in the tab bar when true (decision 0055). */
  sidebarCollapsed?: boolean;
  refreshTerminals: () => void;
  /** Control at the far left of the Tab bar (expand button when sidebar is collapsed). */
  leading: ReactNode;
  /** Optional Files rail toggle button at the far right of the Tab bar while the rail is closed. */
  filesToggle?: ReactNode;
  /** Notices above the Pane area (connection errors, new device, etc.). */
  notices: ReactNode;
}) {
  const { environmentId } = directory;
  const { local } = useWorkbench();
  const navigate = useNavigate();
  const localCoreQuery = useLocalCore();
  const role = use(WindowSceneRole);
  const { selection } = useWindowScene();
  // Which core of this Computer is presented in place (selection store); falls back to URL. Subscribes only to core so switching Spaces or Tabs does not re-render here.
  const chosenCore = useStore(selection.store, ({ choice }) => {
    return choice?.environmentId === environmentId ? choice.coreId : undefined;
  });
  const shown =
    directory.cores.find(({ coreId }) => coreId === (chosenCore ?? selectedSpace?.coreId)) ??
    directory.cores[0];
  if (!shown)
    return (
      <WorkbenchAreaFrame
        tabs={null}
        leading={leading}
        trailing={
          <>
            <WorkbenchTabStatus directory={directory} />
            {filesToggle}
            <ScratchEntrySlot />
          </>
        }
        notices={notices}
      >
        {local ? (
          <EmptyWorkArea
            kind="noCore"
            primaryDisabled={localCoreQuery.isFetching}
            onPrimary={() => {
              refreshTerminals();
              void localCoreQuery.refetch();
            }}
            onSecondary={() => void navigate(settingsLink("general"))}
          />
        ) : (
          <p className="workbench-empty">No core on this computer yet.</p>
        )}
      </WorkbenchAreaFrame>
    );
  // Keep terminals for all local cores mounted (ADR-0028): one layer per core stacked in the same main grid cell, showing only the selected layer; switching cores presents in place.
  return directory.cores.map((core) => {
    const front = core.coreId === shown.coreId;
    return (
      <WorkbenchLayer key={JSON.stringify([environmentId, core.coreId])} hidden={!front}>
        <WindowSceneRole value={front ? role : "hidden"}>
          <CoreWorkbenchArea
            directory={directory}
            computerActive={computerActive}
            core={core}
            workbenchActive={role === "active"}
            spaceId={selectedSpace?.coreId === core.coreId ? selectedSpace.spaceId : undefined}
            sidebarCollapsed={sidebarCollapsed}
            refreshTerminals={refreshTerminals}
            leading={front ? leading : null}
            filesToggle={front ? filesToggle : null}
            notices={front ? notices : null}
          />
        </WindowSceneRole>
      </WorkbenchLayer>
    );
  });
}

/** A mounted layer in the main area: lays out normally in the background, just clipped, inert to input, and skipped by screen readers. */
export function WorkbenchLayer({
  hidden,
  connectionNotice,
  dimPanes,
  children,
}: {
  hidden: boolean;
  connectionNotice?: "grace" | "reconnecting" | "warning" | undefined;
  dimPanes?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="workbench-layer"
      data-layer-hidden={hidden || undefined}
      data-connection-notice={connectionNotice}
      data-dim-panes={dimPanes || undefined}
      inert={hidden}
      aria-hidden={hidden || undefined}
    >
      {children}
    </div>
  );
}
