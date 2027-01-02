import { buildPageAddress } from "@sigo/commands";
import type { Accessor, JSX } from "nsh";
import { computed, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type FilePeekSliceVm,
  type FilesRailSliceVm,
  type LayoutShellSnapshot,
  type PaletteIndexSliceVm,
  type PaneOverviewSliceVm,
  type ScratchSnapshot,
  type ShortcutsSnapshot,
  type SidebarBotsSliceVm,
  type SidebarInboxSliceVm,
  type SidebarSpacesSliceVm,
  SigoComputer,
  SigoLayout,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
} from "sigo-native";

import type { DesktopShellProps } from "./desktop-shell-props.ts";
import { FilePeekOverlay, FilesRail, focusTerminal, insertTargetName } from "./files/index.ts";
import { LendDialogHost } from "./lending/index.ts";
import { PaneOverviewHost } from "./overview/index.ts";
import { CommandPaletteOverlay } from "./palette/index.ts";
import { openSettings } from "./settings/index.ts";
import {
  type CoreLostPhase,
  type DeskShellMainStageSlots,
  type DeskShellOverlaySlots,
  type DeskShellRightRailSlot,
  DeskStateCoreLostView,
  DeskStateEmptyWorkView,
  type EmptyWorkKind,
} from "./shell/index.ts";
import type { ShellSignals } from "./shell/shell-signals.ts";
import type { RightPanelInFront } from "./shortcuts/index.ts";
import { nativeSidebarActions } from "./sidebar/sidebar-actions.ts";
import { QuestionDialog } from "./ui/index.ts";
import { stageKind, WebSurfaceView } from "./web-surface/index.ts";
import { askBeforeClosing } from "./workbench/chrome/close-question.ts";
import { DeskWorkbenchOverlays } from "./workbench/overlays/DeskWorkbenchOverlays.tsx";
import type { ScratchStageBounds } from "./workbench/scratch/scratch-sheet-model.ts";
import { SplitTree } from "./workbench/split/SplitTree.tsx";
import {
  AGENT_PRESETS,
  createAgentAvailabilityCache,
  startInSpace,
  type StripFiles,
  TabStrip,
  type TabStripProps,
} from "./workbench/tabs/index.ts";

export interface ResolveMainStageSlotsInput {
  readonly customSlots?: DeskShellMainStageSlots | undefined;
  readonly snapshot: ShellSignals;
  readonly layout?: Accessor<LayoutShellSnapshot> | undefined;
  readonly computerSnapshot?: Accessor<ComputerSnapshot> | undefined;
  readonly webSurface?: Accessor<WebSurfaceSnapshot> | undefined;
  readonly emptyWorkKind: Accessor<EmptyWorkKind>;
  readonly corePhase: Accessor<CoreLostPhase>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm> | undefined;
  readonly tabs: () => JSX.Element;
  readonly files?: StripFiles | undefined;
  readonly onNewSpace: () => void;
  readonly onOpenSettings: () => void;
}

/** The tabs of the Space in front, once the native side says which they are. */
export function resolveTabStrip(
  { tabBar, layout, scratch, sidebarInbox, tabKeys }: DesktopShellProps,
  strip: Pick<TabStripProps, "leadInset" | "onOpenNewTerminal" | "files">,
): JSX.Element {
  return tabBar ? (
    <TabStrip
      {...strip}
      tabBar={tabBar}
      {...(layout && { layout })}
      {...(scratch && { scratch })}
      {...(sidebarInbox && { inbox: sidebarInbox })}
      {...(tabKeys && { keys: tabKeys })}
    />
  ) : null;
}

export function resolveMainStageSlots(input: ResolveMainStageSlotsInput): DeskShellMainStageSlots {
  return {
    workbench:
      input.customSlots?.workbench ??
      ((stageProps) =>
        input.layout ? (
          <SplitTree
            layout={input.layout}
            snapshot={input.snapshot}
            stageHidden={stageProps.hidden}
            onePane={stageProps.onePane}
            {...(input.sidebarSpaces ? { spaces: input.sidebarSpaces } : {})}
            {...(input.files ? { files: input.files } : {})}
          />
        ) : null),
    tabs: input.customSlots?.tabs ?? input.tabs,
    emptyWork:
      input.customSlots?.emptyWork ??
      ((stageProps) => (
        <EmptyWork input={input} active={stageProps.active} onePane={stageProps.onePane} />
      )),
    coreLost:
      input.customSlots?.coreLost ??
      (() => (
        <DeskStateCoreLostView
          phase={input.corePhase}
          onReconnect={() => {
            void SigoComputer.retry();
          }}
          onLoadCoreLog={() => SigoComputer.coreLog()}
        />
      )),
    webSurface:
      input.customSlots?.webSurface ??
      ((surfaceProps) =>
        input.webSurface ? (
          <WebSurfaceView
            webSurface={input.webSurface}
            active={surfaceProps.active}
            headerInset={surfaceProps.headerInset}
          />
        ) : null),
  };
}

function EmptyWork(props: {
  readonly input: ResolveMainStageSlotsInput;
  readonly active: Accessor<boolean>;
  readonly onePane: Accessor<boolean>;
}) {
  const layout = () => props.input.layout?.();
  const installed = createAgentAvailabilityCache(
    () => (layout()?.connected ? (layout()?.coreId ?? null) : null),
    () => SigoLayout.agentAvailability(),
  );
  // One whose presence is unknown is offered too: its terminal says more.
  const agents = () =>
    AGENT_PRESETS.filter(
      ({ availabilityKey }) => installed.snapshot()?.[availabilityKey] !== "missing",
    ).map(({ id, name, mark }) => ({
      mark,
      label: name,
      onPress: () => startInSpace(layout()?.activeSpaceId ?? "", id),
    }));
  return (
    <DeskStateEmptyWorkView
      kind={props.input.emptyWorkKind}
      active={props.active}
      onePane={props.onePane}
      onFindAgain={() => void SigoComputer.retry()}
      onOpenSettings={props.input.onOpenSettings}
      onNewSpace={props.input.onNewSpace}
      spaceName={() => layout()?.spaces.find((space) => space.active)?.name ?? ""}
      agents={agents}
      onOpenTerminal={() => startInSpace(layout()?.activeSpaceId ?? "", "terminal")}
    />
  );
}

export interface ResolveRightRailSlotInput {
  readonly slots?: { readonly rightRail?: DeskShellRightRailSlot | undefined } | undefined;
  readonly filesRail?: Accessor<FilesRailSliceVm> | undefined;
  readonly filePeek?: Accessor<FilePeekSliceVm> | undefined;
  readonly snapshot: ShellSignals;
  readonly layout?: Accessor<LayoutShellSnapshot> | undefined;
}

export function resolveRightRailSlot(
  input: ResolveRightRailSlotInput,
): DeskShellRightRailSlot | undefined {
  if (input.slots?.rightRail) return input.slots.rightRail;
  if (!input.filesRail) return undefined;
  const slice = input.filesRail;
  return {
    content: () => (
      <FilesRail
        slice={slice}
        peek={input.filePeek}
        insertTarget={() =>
          insertTargetName(slice(), input.snapshot.connection(), input.layout?.())
        }
        onFocusTerminal={() => focusTerminal(input.layout?.())}
      />
    ),
  };
}

export interface DeskOverlayRootProps {
  readonly overlays?: DeskShellOverlaySlots | undefined;
  readonly snapshot: ShellSignals;
  readonly layout?: Accessor<LayoutShellSnapshot> | undefined;
  readonly paneOverview?: Accessor<PaneOverviewSliceVm> | undefined;
  readonly commandTwice?: Accessor<number> | undefined;
  readonly scratch?: Accessor<ScratchSnapshot> | undefined;
  readonly webSurface?: Accessor<WebSurfaceSnapshot> | undefined;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm> | undefined;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm> | undefined;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm> | undefined;
  readonly paletteIndex?: Accessor<PaletteIndexSliceVm> | undefined;
  readonly filePeek?: Accessor<FilePeekSliceVm> | undefined;
  readonly filesRail?: Accessor<FilesRailSliceVm> | undefined;
  /** The open file is shown among all changes (Decision 0187). */
  readonly changesSheet?: Accessor<boolean> | undefined;
  readonly shortcuts?: Accessor<ShortcutsSnapshot> | undefined;
  readonly account?: Accessor<AccountSnapshot> | undefined;
  readonly computerSnapshot?: Accessor<ComputerSnapshot> | undefined;
  readonly computers?: Accessor<ComputersSnapshot> | undefined;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot> | undefined;
  readonly sidebarCollapsed: Accessor<boolean>;
  readonly rightPanel: Accessor<RightPanelInFront>;
  readonly rightRailInlineWidth: Accessor<number>;
  readonly coreLost: Accessor<boolean>;
  readonly newTerminalOpen: Accessor<boolean>;
  readonly onNewTerminalOpenChange: (open: boolean) => void;
  readonly resolvedTheme: Accessor<"dark" | "light">;
  readonly windowWidth: Accessor<number>;
  readonly stageBounds?: Accessor<ScratchStageBounds | undefined>;
}

export function DeskOverlayRoot(props: DeskOverlayRootProps) {
  if (props.layout) askBeforeClosing(props.layout);
  // A slice is a new object each time, so reading it below would build the overlay again.
  const overWorkbench = computed(() => stageKind(props.webSurface?.()) === "workbench");
  return (
    <View
      testID="desk-overlay-root"
      class="absolute inset-0 z-40"
      style={{ pointerEvents: "box-none" }}
    >
      <DeskWorkbenchOverlays
        snapshot={props.snapshot}
        sidebarCollapsed={props.sidebarCollapsed}
        rightRailInlineWidth={props.rightRailInlineWidth}
        coreLost={props.coreLost}
        resolvedTheme={props.resolvedTheme}
        newTerminalOpen={props.newTerminalOpen}
        onNewTerminalOpenChange={props.onNewTerminalOpenChange}
        {...(props.layout ? { layout: props.layout } : {})}
        {...(props.scratch ? { scratch: props.scratch } : {})}
        {...(props.webSurface ? { webSurface: props.webSurface } : {})}
        {...(props.sidebarSpaces ? { sidebarSpaces: props.sidebarSpaces } : {})}
        {...(props.sidebarInbox ? { sidebarInbox: props.sidebarInbox } : {})}
        {...(props.overlays ? { slots: props.overlays } : {})}
        {...(props.stageBounds ? { stageBounds: props.stageBounds } : {})}
        {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
        overview={() =>
          props.paneOverview && props.layout && props.shortcuts ? (
            <PaneOverviewHost
              overview={props.paneOverview}
              layout={props.layout}
              shortcuts={props.shortcuts}
              {...(props.webSurface ? { webSurface: props.webSurface } : {})}
              {...(props.commandTwice ? { commandTwice: props.commandTwice } : {})}
            />
          ) : null
        }
      />

      {() =>
        !props.overlays?.peek && props.filePeek && overWorkbench() ? (
          <FilePeekOverlay
            peek={props.filePeek}
            rail={props.filesRail}
            onFocusTerminal={() => focusTerminal(props.layout?.())}
            windowWidth={props.windowWidth}
            stage={props.stageBounds}
            changesSheet={props.changesSheet}
            insertTarget={() =>
              props.filePeek
                ? insertTargetName(props.filePeek(), props.snapshot.connection(), props.layout?.())
                : null
            }
          />
        ) : null
      }
      {props.overlays?.commandPalette ? (
        props.overlays.commandPalette()
      ) : props.shortcuts ? (
        <CommandPaletteOverlay
          shortcuts={props.shortcuts}
          signedIn={() => props.account?.().phase === "signedIn"}
          sidebarCollapsed={props.sidebarCollapsed}
          rightPanel={props.rightPanel}
          {...(props.layout ? { layout: props.layout } : {})}
          {...(props.paletteIndex ? { paletteIndex: props.paletteIndex } : {})}
          {...(props.sidebarSpaces ? { sidebarSpaces: props.sidebarSpaces } : {})}
          {...(props.webSurface ? { webSurface: props.webSurface } : {})}
        />
      ) : null}

      <LendDialogHost
        inbox={() => props.sidebarInbox?.()}
        isThisComputer={(id) =>
          props.sidebarSpaces?.().computers.some((one) => one.isSelf && one.environmentId === id) ??
          false
        }
        onStep={(step, { target }) => {
          if (step === "openTerminal") nativeSidebarActions.openTarget(target);
          else if (step === "newTerminal") props.onNewTerminalOpenChange(true);
          else if (step === "updateSigo") openSettings("general");
          else
            nativeSidebarActions.openPage(
              "bot:new",
              buildPageAddress({ kind: "newBot", environmentId: target.environmentId }),
              "New Bot",
            );
        }}
      />
      <QuestionDialog />
    </View>
  );
}
