import type { Accessor } from "nsh";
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
  type TabBarSliceVm,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { SensitiveActionDialog } from "./account/index.ts";
import { FilePeekOverlay, FilesRail } from "./files/index.ts";
import { InboxPanel } from "./inbox/index.ts";
import { CommandPaletteOverlay } from "./palette/index.ts";
import {
  AddPhoneDialog,
  type DesktopSettingsPageSlots,
  type DesktopSettingsSection,
  SettingsDialog,
} from "./settings/index.ts";
import {
  type CoreLostPhase,
  type DeskShellMainStageSlots,
  type DeskShellOverlaySlots,
  type DeskShellRightRailSlot,
  type DeskShellSidebarSlots,
  type DeskShellTitleBarSlots,
  DeskStateCoreLostView,
  DeskStateEmptyWorkView,
  type EmptyWorkKind,
} from "./shell/index.ts";
import { DesktopShortcutsBootstrap } from "./shortcuts/index.ts";
import { createDefaultSidebarBotsSlots } from "./sidebar-bots/index.ts";
import { SpacesSection } from "./sidebar/index.ts";
import { UpdatePrompts } from "./updater/UpdatePrompts.tsx";
import { WebSurfaceView } from "./web-surface/index.ts";
import { DeskWorkbenchOverlays } from "./workbench/overlays/DeskWorkbenchOverlays.tsx";
import { SplitTree } from "./workbench/split/SplitTree.tsx";
import { CollapsedSpaceChip, TabBar, TitleBarHints } from "./workbench/tabs/index.ts";

export interface ResolveTitleBarSlotsInput {
  readonly customSlots?: DeskShellTitleBarSlots | undefined;
  readonly activeSpaceId: Accessor<string>;
  readonly activeSpaceName: Accessor<string>;
  readonly viewerPresence: Accessor<string>;
  readonly directoryFreshness: Accessor<string>;
  readonly tabBar?: Accessor<TabBarSliceVm> | undefined;
  readonly layout?: Accessor<LayoutShellSnapshot> | undefined;
  readonly scratch?: Accessor<ScratchSnapshot> | undefined;
}

export function resolveTitleBarSlots(input: ResolveTitleBarSlotsInput): DeskShellTitleBarSlots {
  return {
    leading:
      input.customSlots?.leading ??
      (() => (
        <CollapsedSpaceChip spaceId={input.activeSpaceId} spaceName={input.activeSpaceName} />
      )),
    tabs:
      input.customSlots?.tabs ??
      (() =>
        input.tabBar || input.layout ? (
          <TabBar
            {...(input.tabBar ? { tabBar: input.tabBar } : {})}
            {...(input.layout ? { layout: input.layout } : {})}
            {...(input.scratch ? { scratch: input.scratch } : {})}
          />
        ) : null),
    trailing:
      input.customSlots?.trailing ??
      (() => (
        <TitleBarHints
          viewerPresence={input.viewerPresence}
          directoryFreshness={input.directoryFreshness}
        />
      )),
  };
}

export interface ResolveSidebarSlotsInput {
  readonly customSlots?: DeskShellSidebarSlots | undefined;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm> | undefined;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm> | undefined;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm> | undefined;
  readonly computers?: Accessor<ComputersSnapshot> | undefined;
  readonly activeWebRoute: Accessor<string>;
  readonly resolvedTheme: Accessor<"dark" | "light">;
  readonly onOpenSettings: () => void;
  readonly onOpenAddPhone: () => void;
  readonly onOpenAccountAndDevices: () => void;
}

export function resolveSidebarSlots(input: ResolveSidebarSlotsInput): DeskShellSidebarSlots {
  const defaultBotsSlots = input.sidebarBots
    ? createDefaultSidebarBotsSlots({
        slice: input.sidebarBots,
        activeWebRoute: input.activeWebRoute,
        onOpenSettings: input.onOpenSettings,
        onOpenAddPhone: input.onOpenAddPhone,
        onOpenAccountAndDevices: input.onOpenAccountAndDevices,
      })
    : {};

  return {
    ...(input.customSlots?.search ? { search: input.customSlots.search } : {}),
    ...(input.customSlots?.bots
      ? { bots: input.customSlots.bots }
      : defaultBotsSlots.bots
        ? { bots: defaultBotsSlots.bots }
        : {}),
    spaces:
      input.customSlots?.spaces ??
      (() =>
        input.sidebarSpaces ? (
          <SpacesSection
            spaces={input.sidebarSpaces}
            {...(input.computers ? { computers: input.computers } : {})}
          />
        ) : null),
    inbox:
      input.customSlots?.inbox ??
      (() =>
        input.sidebarInbox ? (
          <InboxPanel inbox={input.sidebarInbox} theme={input.resolvedTheme()} />
        ) : null),
    ...(input.customSlots?.explainers
      ? { explainers: input.customSlots.explainers }
      : defaultBotsSlots.explainers
        ? { explainers: defaultBotsSlots.explainers }
        : {}),
    ...(input.customSlots?.footer
      ? { footer: input.customSlots.footer }
      : defaultBotsSlots.footer
        ? { footer: defaultBotsSlots.footer }
        : {}),
  };
}

export interface ResolveMainStageSlotsInput {
  readonly customSlots?: DeskShellMainStageSlots | undefined;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot> | undefined;
  readonly computerSnapshot?: Accessor<ComputerSnapshot> | undefined;
  readonly webSurface?: Accessor<WebSurfaceSnapshot> | undefined;
  readonly emptyWorkKind: Accessor<EmptyWorkKind>;
  readonly corePhase: Accessor<CoreLostPhase>;
  readonly onNewTerminal: () => void;
  readonly onOpenSettings: () => void;
}

export function resolveMainStageSlots(input: ResolveMainStageSlotsInput): DeskShellMainStageSlots {
  return {
    workbench:
      input.customSlots?.workbench ??
      ((stageProps: { readonly hidden: Accessor<boolean> }) =>
        input.layout ? (
          <SplitTree
            layout={input.layout}
            snapshot={input.snapshot}
            stageHidden={stageProps.hidden}
          />
        ) : null),
    emptyWork:
      input.customSlots?.emptyWork ??
      (() => (
        <DeskStateEmptyWorkView
          kind={input.emptyWorkKind}
          onNewTerminal={input.onNewTerminal}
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
          socketPath={() => input.computerSnapshot?.().coreSocket ?? ""}
          onRetry={() => {
            void SigoComputer.retry();
          }}
          onUseAnotherSocket={input.onOpenSettings}
        />
      )),
    webSurface:
      input.customSlots?.webSurface ??
      ((surfaceProps: { readonly active: Accessor<boolean> }) =>
        input.webSurface ? (
          <WebSurfaceView webSurface={input.webSurface} active={surfaceProps.active} />
        ) : null),
  };
}

export interface ResolveRightRailSlotInput {
  readonly customSlot?: DeskShellRightRailSlot | undefined;
  readonly filesRail?: Accessor<FilesRailSliceVm> | undefined;
  readonly width: Accessor<number>;
  readonly onWidthChange: (nextWidth: number) => void;
}

export function resolveRightRailSlot(
  input: ResolveRightRailSlotInput,
): DeskShellRightRailSlot | undefined {
  if (input.customSlot) return input.customSlot;
  if (!input.filesRail) return undefined;
  const slice = input.filesRail;
  return {
    content: (railProps) => (
      <FilesRail
        slice={slice}
        mode={railProps.mode}
        width={input.width}
        onWidthChange={input.onWidthChange}
        onClose={railProps.onClose}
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
  readonly shortcuts?: Accessor<ShortcutsSnapshot> | undefined;
  readonly account?: Accessor<AccountSnapshot> | undefined;
  readonly computerSnapshot?: Accessor<ComputerSnapshot> | undefined;
  readonly computers?: Accessor<ComputersSnapshot> | undefined;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot> | undefined;
  readonly sidebarCollapsed: Accessor<boolean>;
  readonly coreLost: Accessor<boolean>;
  readonly newTerminalOpen: Accessor<boolean>;
  readonly onNewTerminalOpenChange: (open: boolean) => void;
  readonly settingsOpen: Accessor<boolean>;
  readonly onSettingsOpenChange: (open: boolean) => void;
  readonly settingsSection: Accessor<DesktopSettingsSection>;
  readonly settingsRestorePaneId: Accessor<string>;
  readonly addPhoneOpen: Accessor<boolean>;
  readonly onAddPhoneOpenChange: (open: boolean) => void;
  readonly resolvedTheme: Accessor<"dark" | "light">;
  readonly windowWidth: Accessor<number>;
  readonly settingsPageSlots?: DesktopSettingsPageSlots | undefined;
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
      />

      {!props.overlays?.peek && props.filePeek ? (
        <FilePeekOverlay peek={props.filePeek} windowWidth={props.windowWidth} />
      ) : null}

      {props.overlays?.commandPalette ? (
        props.overlays.commandPalette()
      ) : props.shortcuts ? (
        <CommandPaletteOverlay
          shortcuts={props.shortcuts}
          signedIn={() => props.account?.().phase === "signedIn"}
          {...(props.layout ? { layout: props.layout } : {})}
          {...(props.paletteIndex ? { paletteIndex: props.paletteIndex } : {})}
        />
      ) : null}

      {props.overlays?.settingsDialog ? (
        props.overlays.settingsDialog({
          open: props.settingsOpen,
          onOpenChange: props.onSettingsOpenChange,
        })
      ) : (
        <SettingsDialog
          open={props.settingsOpen}
          onOpenChange={props.onSettingsOpenChange}
          initialSection={props.settingsSection}
          restorePaneId={props.settingsRestorePaneId}
          theme={props.resolvedTheme}
          snapshot={props.snapshot}
          {...(props.layout ? { layout: props.layout } : {})}
          {...(props.account ? { account: props.account } : {})}
          {...(props.computerSnapshot ? { computerSnapshot: props.computerSnapshot } : {})}
          {...(props.computers ? { computers: props.computers } : {})}
          {...(props.sidebarBots ? { sidebarBots: props.sidebarBots } : {})}
          {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
          {...(props.shortcuts ? { shortcuts: props.shortcuts } : {})}
          {...(props.webSurface ? { webSurface: props.webSurface } : {})}
          {...(props.settingsPageSlots ? { pageSlots: props.settingsPageSlots } : {})}
        />
      )}

      <AddPhoneDialog
        open={props.addPhoneOpen}
        onOpenChange={props.onAddPhoneOpenChange}
        {...(props.account ? { account: props.account } : {})}
      />

      {props.account ? (
        <SensitiveActionDialog account={props.account} theme={props.resolvedTheme} />
      ) : null}

      {props.updaterSnapshot ? (
        <UpdatePrompts
          snapshot={props.updaterSnapshot}
          theme={props.resolvedTheme}
          showSettings={() => false}
        />
      ) : null}

      {props.shortcuts ? (
        <DesktopShortcutsBootstrap
          shortcuts={props.shortcuts}
          {...(props.layout ? { layout: props.layout } : {})}
        />
      ) : null}
    </View>
  );
}
