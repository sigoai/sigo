// Render tree for one mounted core workbench: Tab bar, notices and alerts, dialogs, and the stage
// with the single shown Tab panel. State and actions come from the scene, editing, pane, navigation,
// arrangement, handler, and focus hooks so this file only composes the public surface.
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/index.ts";
import { getCachedEnvironmentProjection } from "../environment/environment-projection.ts";
import { EmptyWorkArea } from "./empty-work-area.tsx";
import { EndTargetChanged } from "./layout-api.ts";
import { showsLayoutError } from "./layout-status.ts";
import { machineTargetBannerText } from "./machine-target-status.ts";
import { dialogComputers } from "./new-terminal.ts";
import { NewTerminalDialog } from "./new-terminal.tsx";
import { PaneInboxContext } from "./pane-inbox.ts";
import { requestPaneFocus } from "./pane-requests.ts";
import { ScratchEntrySlot } from "./scratch/scratch-entry.tsx";
import { RuntimeScopeContext } from "./terminal-runtime/use-terminal-runtime.ts";
import { EmptySpacePanel, WorkbenchAreaFrame } from "./workbench-area-frame.tsx";
import type { WorkbenchArrangement } from "./workbench-layout-arrangement.tsx";
import type { LayoutEditing } from "./workbench-layout-editing.ts";
import type { WorkbenchFocus } from "./workbench-layout-focus.ts";
import type { WorkbenchPaneHandlers } from "./workbench-layout-handlers.ts";
import type { WorkbenchNavigation as WorkbenchNavigationActions } from "./workbench-layout-navigation.ts";
import type { WorkbenchPanes } from "./workbench-layout-panes.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";
import type { WorkbenchSpaces } from "./workbench-layout-spaces.ts";
import { WorkbenchNavigation } from "./workbench-navigation-actions.tsx";
import { WorkbenchTabStatus } from "./workbench-status.tsx";
import { WorkbenchTabPanel } from "./workbench-tab-panel.tsx";

export function WorkbenchLayoutView({
  scene,
  editing,
  panes: paneState,
  navigation,
  spaces,
  arrangement,
  handlers,
  focus,
}: {
  scene: WorkbenchScene;
  editing: LayoutEditing;
  panes: WorkbenchPanes;
  navigation: WorkbenchNavigationActions;
  spaces: WorkbenchSpaces;
  arrangement: WorkbenchArrangement;
  handlers: WorkbenchPaneHandlers;
  focus: WorkbenchFocus;
}) {
  const { submit } = editing;
  const { namedTabs, tabBar, adjustment, adjustmentBlocked } = arrangement;
  const { viewers, cancelCreating, created, canConfirmEnd, confirmEnd } = paneState;
  const { canZoom, navigateTab } = navigation;
  const { spaceTarget, createBlocked, createSpace, createFirstTerminal, createNewTab } = spaces;
  const { paneActions, paneInbox } = handlers;
  const { focusedCwd } = focus;
  const {
    directory,
    core,
    leading,
    filesToggle,
    notices,
    environmentId,
    client,
    stores,
    coreLink,
    machineOffline,
    machineRecoveries,
    layout,
    edit,
    movePaneUnsupported,
    computers,
    focusPane,
    creating,
    ending,
    setEnding,
    space,
    tab,
    layoutUnavailable,
    disabled,
    editedIntent,
    showEditError,
    expanded,
    focused,
    focusedNode,
    panes: panesRef,
    setStageElement,
    stage,
    runtimeScope,
    pageVisible,
    computerActive,
    panels,
    remoteMounts,
  } = scene;

  return (
    <WorkbenchAreaFrame
      panes={panesRef}
      tabs={tabBar}
      leading={leading}
      trailing={
        <>
          <WorkbenchTabStatus directory={directory} viewers={viewers} />
          {filesToggle}
          <ScratchEntrySlot />
        </>
      }
      notices={notices}
    >
      {adjustment.dialog}
      {space && tab && spaceTarget && focused && (
        <WorkbenchNavigation
          spaceId={space.id}
          tabId={tab.id}
          tabs={namedTabs}
          root={tab.root}
          expanded={expanded}
          focused={focused}
          target={spaceTarget}
          blocked={
            coreLink.lost || layoutUnavailable ? "Current workbench is unavailable" : undefined
          }
          selectTab={navigateTab}
          focusPane={({ paneId, element, input, resumeSource }) => {
            focusPane(paneId);
            if (element.querySelector(".terminal-viewport"))
              requestPaneFocus(
                stores,
                { environmentId, coreId: core.coreId, spaceId: space.id, tabId: tab.id, paneId },
                input,
                { target: element, resumeSource },
              );
            else resumeSource?.();
          }}
        />
      )}
      <Dialog
        open={!!ending}
        onOpenChange={(open) => {
          if (!open) setEnding(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>End terminal?</DialogTitle>
            <DialogDescription>
              The terminal will stop running and other observers will be disconnected.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setEnding(undefined)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={!canConfirmEnd} onClick={confirmEnd}>
              End terminal
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {creating && (
        <NewTerminalDialog
          computers={dialogComputers(
            getCachedEnvironmentProjection(client)?.directory ?? directory,
            computers,
          )}
          current={
            space && { environmentId, coreId: core.coreId, spaceId: space.id, cwd: focusedCwd }
          }
          focused={
            space && tab && focused && focusedNode?.type === "block"
              ? {
                  environmentId,
                  coreId: core.coreId,
                  spaceId: space.id,
                  tabId: tab.id,
                  paneId: focused,
                }
              : undefined
          }
          initialPlacement="tab"
          onCreated={created}
          onClose={cancelCreating}
        />
      )}
      {core.machine && core.machine.state !== "connected" && (
        <Alert
          variant="destructive"
          data-slot="machine-disconnected"
          data-target={core.machine.name}
          data-state={core.machine.state}
        >
          <AlertDescription>{machineTargetBannerText(core.machine)}</AlertDescription>
        </Alert>
      )}
      {layout.isPending && (
        <p role="status" className="workbench-empty">
          Loading layout…
        </p>
      )}
      {showsLayoutError({
        isError: layoutUnavailable,
        coreLost: coreLink.lost,
        machine: core.machine,
      }) && (
        <Alert variant="destructive">
          <AlertDescription>Could not load layout. Retrying…</AlertDescription>
        </Alert>
      )}
      {showEditError && (
        <Alert variant="destructive">
          <AlertDescription>
            <span>
              {edit.error instanceof EndTargetChanged
                ? "Layout changed. Select the terminal again and confirm ending it."
                : "Layout change was not confirmed. Check the layout and terminal status."}
            </span>
            {editedIntent &&
              editedIntent.kind !== "close-pane" &&
              editedIntent.kind !== "close-tab" && (
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={disabled}
                  onClick={() => submit(editedIntent)}
                >
                  Retry
                </Button>
              )}
          </AlertDescription>
        </Alert>
      )}
      {!!edit.data?.releaseFailures?.length && (
        <Alert variant="destructive">
          <AlertDescription>
            Layout updated, but cleanup could not be confirmed for these terminals. Check their
            status:
            {edit.data.releaseFailures.map(({ address, operation, reason }) => (
              <span key={`${operation}:${address}`}>
                {" "}
                {address} (
                {reason === "still_in_layout"
                  ? "still in layout; not ended"
                  : operation === "end"
                    ? "could not confirm whether it ended"
                    : "could not confirm whether shared tag was cleared"}
                )
              </span>
            ))}
          </AlertDescription>
        </Alert>
      )}
      {edit.data?.obsolete && editedIntent?.kind !== "move-pane" && (
        <p role="status">Layout changed on another device. Select the pane or tab again.</p>
      )}
      {layout.data &&
        !space &&
        (core.terminals.length === 0 ? (
          <EmptyWorkArea
            kind="noTerminals"
            local={!remoteMounts}
            primaryDisabled={disabled || createSpace.isPending}
            onPrimary={createFirstTerminal}
          />
        ) : (
          <p className="workbench-empty">No Spaces on this computer yet.</p>
        ))}
      {space && (
        <RuntimeScopeContext value={runtimeScope}>
          <PaneInboxContext value={paneInbox}>
            <div
              ref={setStageElement}
              className="workbench-stage"
              data-canvas-stage={stage ? "" : undefined}
            >
              {!tab &&
                (core.terminals.length === 0 ? (
                  <div className="workbench-tree" data-scene-space={space.id} data-scene-tab="">
                    <EmptyWorkArea
                      kind="noTerminals"
                      local={!remoteMounts}
                      primaryDisabled={disabled || Boolean(createBlocked)}
                      onPrimary={() => void createNewTab()}
                    />
                  </div>
                ) : (
                  <EmptySpacePanel spaceId={space.id} />
                ))}
              {panels.map(({ space: item, tab: entry, visible }) => {
                const panelExpanded = visible ? expanded : undefined;
                return (
                  <WorkbenchTabPanel
                    key={`${item.id}:${entry.id}`}
                    environmentId={environmentId}
                    coreId={core.coreId}
                    spaceId={item.id}
                    tab={entry}
                    stage={stage}
                    layoutVersion={layout.data?.version}
                    visible={visible}
                    computerActive={computerActive}
                    live={
                      computerActive && visible && pageVisible && !coreLink.lost && !machineOffline
                    }
                    focused={visible ? focused : undefined}
                    expanded={panelExpanded}
                    canZoom={visible && canZoom}
                    adjustable={visible && !adjustmentBlocked}
                    splitPreview={visible ? adjustment.splitPreview : undefined}
                    disabled={disabled}
                    dragDisabled={movePaneUnsupported}
                    repository={layout.data?.repositories?.[item.id]}
                    recoveries={coreLink.recoveries}
                    machine={core.machine}
                    machineRecoveries={machineRecoveries}
                    actions={paneActions}
                  />
                );
              })}
            </div>
          </PaneInboxContext>
        </RuntimeScopeContext>
      )}
    </WorkbenchAreaFrame>
  );
}
