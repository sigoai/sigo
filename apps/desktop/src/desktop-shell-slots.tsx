import type { Accessor, JSX } from "nsh";
import { View } from "nsh";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type FilePeekSliceVm,
  type FilesRailSliceVm,
  type LayoutShellSnapshot,
  type PaletteIndexSliceVm,
  type ScratchSnapshot,
  type ShellSnapshot,
  type ShortcutsSnapshot,
  type SidebarBotsSliceVm,
  type SidebarInboxSliceVm,
  type SidebarSpacesSliceVm,
  SigoComputer,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { FilePeekOverlay, FilesRail, focusTerminal, insertTargetName } from "./files/index.ts";
import { CommandPaletteOverlay } from "./palette/index.ts";
import {
  type CoreLostPhase,
  type DeskShellMainStageSlots,
  type DeskShellOverlaySlots,
  type DeskShellRightRailSlot,
  DeskStateCoreLostView,
  DeskStateEmptyWorkView,
  type EmptyWorkKind,
} from "./shell/index.ts";
import { UpdatePrompts } from "./updater/UpdatePrompts.tsx";
import { WebSurfaceView } from "./web-surface/index.ts";
import type { PaneFiles } from "./workbench/chrome/PaneTitleRow.tsx";
import { DeskWorkbenchOverlays } from "./workbench/overlays/DeskWorkbenchOverlays.tsx";
import type { ScratchStageBounds } from "./workbench/scratch/scratch-sheet-model.ts";
import { SplitTree } from "./workbench/split/SplitTree.tsx";

export interface ResolveMainStageSlotsInput {
  readonly customSlots?: DeskShellMainStageSlots | undefined;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot> | undefined;
  readonly computerSnapshot?: Accessor<ComputerSnapshot> | undefined;
  readonly webSurface?: Accessor<WebSurfaceSnapshot> | undefined;
  readonly emptyWorkKind: Accessor<EmptyWorkKind>;
  readonly corePhase: Accessor<CoreLostPhase>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm> | undefined;
  readonly files?: PaneFiles | undefined;
  readonly home?: (() => JSX.Element) | undefined;
  readonly onOpenSettings: () => void;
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
            leadInset={stageProps.leadInset}
            {...(input.sidebarSpaces ? { spaces: input.sidebarSpaces } : {})}
            {...(input.files ? { files: input.files } : {})}
          />
        ) : null),
    emptyWork:
      input.customSlots?.emptyWork ??
      (() => (
        <DeskStateEmptyWorkView
          kind={input.emptyWorkKind}
          onFindAgain={() => {
            void SigoComputer.retry();
          }}
          onOpenSettings={input.onOpenSettings}
        />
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
    ...(input.customSlots?.home
      ? { home: input.customSlots.home }
      : input.home
        ? { home: input.home }
        : {}),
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

export interface ResolveRightRailSlotInput {
  readonly slots?: { readonly rightRail?: DeskShellRightRailSlot | undefined } | undefined;
  readonly filesRail?: Accessor<FilesRailSliceVm> | undefined;
  readonly filePeek?: Accessor<FilePeekSliceVm> | undefined;
  readonly snapshot: Accessor<ShellSnapshot>;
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
        insertTarget={() => insertTargetName(slice(), input.snapshot(), input.layout?.())}
      />
    ),
  };
}

export interface DeskOverlayRootProps {
  readonly overlays?: DeskShellOverlaySlots | undefined;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot> | undefined;
  readonly scratch?: Accessor<ScratchSnapshot> | undefined;
  readonly webSurface?: Accessor<WebSurfaceSnapshot> | undefined;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm> | undefined;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm> | undefined;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm> | undefined;
  readonly paletteIndex?: Accessor<PaletteIndexSliceVm> | undefined;
  readonly filePeek?: Accessor<FilePeekSliceVm> | undefined;
  readonly filesRail?: Accessor<FilesRailSliceVm> | undefined;
  readonly shortcuts?: Accessor<ShortcutsSnapshot> | undefined;
  readonly account?: Accessor<AccountSnapshot> | undefined;
  readonly computerSnapshot?: Accessor<ComputerSnapshot> | undefined;
  readonly computers?: Accessor<ComputersSnapshot> | undefined;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot> | undefined;
  readonly sidebarCollapsed: Accessor<boolean>;
  readonly rightRailInlineWidth: Accessor<number>;
  readonly coreLost: Accessor<boolean>;
  readonly newTerminalOpen: Accessor<boolean>;
  readonly onNewTerminalOpenChange: (open: boolean) => void;
  readonly resolvedTheme: Accessor<"dark" | "light">;
  readonly windowWidth: Accessor<number>;
  readonly stageBounds?: Accessor<ScratchStageBounds | undefined>;
}

export function DeskOverlayRoot(props: DeskOverlayRootProps) {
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
      />

      {() =>
        !props.overlays?.peek &&
        props.filePeek &&
        (props.webSurface?.().presentation.kind ?? "workbench") === "workbench" ? (
          <FilePeekOverlay
            peek={props.filePeek}
            rail={props.filesRail}
            onFocusTerminal={() => focusTerminal(props.layout?.())}
            windowWidth={props.windowWidth}
            insertTarget={() =>
              props.filePeek
                ? insertTargetName(props.filePeek(), props.snapshot(), props.layout?.())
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
          {...(props.layout ? { layout: props.layout } : {})}
          {...(props.paletteIndex ? { paletteIndex: props.paletteIndex } : {})}
          {...(props.sidebarSpaces ? { sidebarSpaces: props.sidebarSpaces } : {})}
          {...(props.webSurface ? { webSurface: props.webSurface } : {})}
        />
      ) : null}

      {props.updaterSnapshot ? (
        <UpdatePrompts snapshot={props.updaterSnapshot} theme={props.resolvedTheme} />
      ) : null}
    </View>
  );
}
