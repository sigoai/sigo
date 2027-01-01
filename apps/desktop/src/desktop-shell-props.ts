import type { Accessor } from "nsh";
import type {
  AccountSnapshot,
  ComputerSnapshot,
  ComputersSnapshot,
  FilePeekSliceVm,
  FilesRailSliceVm,
  InboxDeviceApproval,
  LayoutShellSnapshot,
  PaletteIndexSliceVm,
  PaneOverviewSliceVm,
  ScratchSnapshot,
  ShortcutsSnapshot,
  SidebarChromeSnapshot,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  TabBarSliceVm,
  UpdaterSnapshot,
  WebSurfaceSnapshot,
  WindowChromeSliceVm,
} from "sigo-native";

import type { DeskShellSlots, ShellChromeActions } from "./shell/index.ts";
import type { ShellSignals } from "./shell/shell-signals.ts";
import type { TabKeys } from "./shortcuts/index.ts";

export interface DesktopShellProps {
  readonly snapshot: ShellSignals;
  readonly windowChrome?: Accessor<WindowChromeSliceVm>;
  /** What the person chose for the sidebar and the Files rail. The native controller owns it. */
  readonly sidebarChrome?: Accessor<SidebarChromeSnapshot>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm>;
  readonly paletteIndex?: Accessor<PaletteIndexSliceVm>;
  readonly filesRail?: Accessor<FilesRailSliceVm>;
  readonly filePeek?: Accessor<FilePeekSliceVm>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  /** The tabs of the Space in front. */
  readonly tabBar?: Accessor<TabBarSliceVm>;
  /** Every pane of the Space in front. */
  readonly paneOverview?: Accessor<PaneOverviewSliceVm>;
  /** Another number each time Command was pressed twice. */
  readonly commandTwice?: Accessor<number>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly shortcuts?: Accessor<ShortcutsSnapshot>;
  /** The keys of the tabs while Command is held, else null. */
  readonly tabKeys?: Accessor<TabKeys | null>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly windowWidth?: Accessor<number>;
  readonly fullScreen?: Accessor<boolean>;
  /** The window controls stand on this line, from the top of the window. */
  readonly onBarLine?: (line: number) => void;
  /** Asks for the devices that wait for approval on this computer. */
  readonly loadDeviceApprovals?: () => Promise<readonly InboxDeviceApproval[]>;
  /** Replaces the native owner of `sidebarChrome` in tests and fixtures. */
  readonly chromeActions?: ShellChromeActions;
  readonly slots?: DeskShellSlots;
}
