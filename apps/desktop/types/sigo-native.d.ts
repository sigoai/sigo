import type { SigoAddPhoneModule } from "./sigo-native/add-phone.d.ts";
import type { SigoConnectorsModule } from "./sigo-native/connectors.d.ts";
import type { SigoExplainerReadyModule } from "./sigo-native/explainer-ready.d.ts";
import type { SigoFilesModule } from "./sigo-native/files.d.ts";
import type { SigoInboxModule } from "./sigo-native/inbox.d.ts";
import type { SigoLivePreviewModule } from "./sigo-native/live-preview.d.ts";
import type { SigoModelsModule } from "./sigo-native/models.d.ts";
import type { SigoDevicesModule } from "./sigo-native/owner-devices.d.ts";
import type {
  SigoAccountModule,
  SigoComputerModule,
  SigoComputersModule,
  SigoMenuProbeModule,
  SigoNativeMetricsModule,
  SigoShortcutsModule,
  SigoUpdaterModule,
  SigoWindowModule,
} from "./sigo-native/platform.d.ts";
import type { SigoProjectionModule } from "./sigo-native/projection.d.ts";
import type { SigoScratchModule } from "./sigo-native/scratch.d.ts";
import type { SigoSidebarChromeModule } from "./sigo-native/sidebar-chrome.d.ts";
import type { SigoWebSurfaceModule } from "./sigo-native/web-surface.d.ts";
import type {
  SigoChatModule,
  SigoLayoutModule,
  SigoShellModule,
} from "./sigo-native/workbench.d.ts";

export type * from "./sigo-native/add-phone.d.ts";
export type * from "./sigo-native/connectors.d.ts";
export type * from "./sigo-native/explainer-ready.d.ts";
export type * from "./sigo-native/inbox.d.ts";
export type * from "./sigo-native/live-preview.d.ts";
export type * from "./sigo-native/models.d.ts";
export type * from "./sigo-native/owner-devices.d.ts";
export type * from "./sigo-native/pane-resize.d.ts";
export type * from "./sigo-native/platform.d.ts";
export type * from "./sigo-native/projection.d.ts";
export type * from "./sigo-native/scratch.d.ts";
export type * from "./sigo-native/sidebar-chrome.d.ts";
export type * from "./sigo-native/web-surface.d.ts";
export type * from "./sigo-native/workbench.d.ts";

export const SigoShell: SigoShellModule;
export const SigoLayout: SigoLayoutModule;
export const SigoChat: SigoChatModule;
export const SigoAddPhone: SigoAddPhoneModule;
export const SigoAccount: SigoAccountModule;
export const SigoComputers: SigoComputersModule;
export const SigoUpdater: SigoUpdaterModule;
export const SigoComputer: SigoComputerModule;
export const SigoShortcuts: SigoShortcutsModule;
export const SigoMenuProbe: SigoMenuProbeModule;
export const SigoNativeMetrics: SigoNativeMetricsModule;
export const SigoWindow: SigoWindowModule;
export const SigoScratch: SigoScratchModule;
export const SigoInbox: SigoInboxModule;
export const SigoProjection: SigoProjectionModule;
export const SigoExplainerReady: SigoExplainerReadyModule;
export const SigoLivePreview: SigoLivePreviewModule;
export const SigoSidebarChrome: SigoSidebarChromeModule;
export const SigoFiles: SigoFilesModule;
export const SigoWebSurface: SigoWebSurfaceModule;
export const SigoConnectors: SigoConnectorsModule;
export const SigoModels: SigoModelsModule;
export const SigoDevices: SigoDevicesModule;
