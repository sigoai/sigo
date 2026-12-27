// Zod schemas for native NSH Desktop automation snapshots (`sigo.automation.v1`).
import { z } from "zod";

export const paneSummarySchema = z.object({
  paneId: z.string(),
  terminalId: z.string(),
  title: z.string(),
  cols: z.number(),
  rows: z.number(),
  visible: z.boolean(),
  focused: z.boolean(),
  controlState: z.string(),
  scrollbackRowsFromBottom: z.number().optional(),
  atBottom: z.boolean().optional(),
  searchOpen: z.boolean().optional(),
  searchQuery: z.string().optional(),
  searchCaseSensitive: z.boolean().optional(),
  searchMatchTotal: z.number().optional(),
  searchActiveIndex: z.number().optional(),
  fontFamily: z.string().optional(),
  fontSizePx: z.number().optional(),
  passwordInput: z.boolean().optional(),
  keyboardAccess: z.string().optional(),
  isRemoteMachine: z.boolean().optional(),
  kittyPlacementCount: z.number().optional(),
});

export type PaneSummary = z.infer<typeof paneSummarySchema>;

export const shellSnapshotSchema = z.object({
  windowTitle: z.string(),
  statusLabel: z.string(),
  counter: z.number(),
  revision: z.number(),
  reducedMotion: z.boolean(),
  openAtLogin: z.boolean(),
  lastExternalUrl: z.string(),
  runtimeReady: z.boolean(),
  automationActive: z.boolean(),
  connectionState: z.string(),
  environmentId: z.string(),
  daemonPid: z.number(),
  terminalFontFamily: z.string().optional(),
  terminalFontSizePx: z.number().optional(),
  terminalOptionAsAlt: z.string().optional(),
  secureKeyboardEntry: z.boolean().optional(),
  panes: z.array(paneSummarySchema),
});

export type ShellSnapshot = z.infer<typeof shellSnapshotSchema>;

export const paneMetricsSchema = z.object({
  paneId: z.string(),
  terminalId: z.string(),
  cols: z.number(),
  rows: z.number(),
  visible: z.boolean(),
  focused: z.boolean(),
  controlState: z.string(),
  lastTake: z.enum(["none", "taken", "conflict", "unavailable"]),
  renderCount: z.number(),
  renderThreadAlive: z.boolean(),
  lastPresentUs: z.number(),
  mountCount: z.number().optional(),
  renderThreadSpawnCount: z.number().optional(),
  outputBytes: z.number(),
  inputBytes: z.number(),
});

export type PaneMetrics = z.infer<typeof paneMetricsSchema>;

export const glyphCacheStatsSchema = z.object({
  hits: z.number(),
  misses: z.number(),
  placeholderFramesMax: z.number(),
  placeholderFramesTotal: z.number(),
  glyphsResolved: z.number(),
  cachedEntries: z.number(),
  prewarmDone: z.number(),
  prewarmMs: z.number().nullable(),
  readyUsMax: z.number(),
});

export type GlyphCacheStats = z.infer<typeof glyphCacheStatsSchema>;

const imeRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export const paneImeSnapshotSchema = z.object({
  hasMarkedText: z.boolean(),
  markedRange: z.tuple([z.number(), z.number()]).nullable(),
  selectedRange: z.tuple([z.number(), z.number()]).nullable(),
  preeditText: z.string(),
  cursorCol: z.number(),
  cursorRow: z.number(),
  cols: z.number(),
  rows: z.number(),
  cellWidthPt: z.number(),
  cellHeightPt: z.number(),
  firstRectScreen: imeRectSchema,
  firstRectLocal: imeRectSchema,
  actualRange: z.tuple([z.number(), z.number()]),
  windowFrame: imeRectSchema.nullable(),
});

export type PaneImeSnapshot = z.infer<typeof paneImeSnapshotSchema>;

const daemonDescriptorSchema = z.object({
  environmentId: z.string(),
  appVersion: z.string(),
  pid: z.number(),
  startedAtMs: z.number(),
  host: z.string(),
});

export const daemonHelloSchema = z.object({
  protocolVersion: z.number(),
  appVersion: z.string(),
  features: z.array(z.string()),
  daemon: daemonDescriptorSchema.nullable(),
});

export const daemonStatusSchema = z.object({
  linkState: z.string(),
  serviceOrigin: z.string(),
  trustedDevices: z.number(),
  workbenchOrigin: z.string(),
  daemon: daemonDescriptorSchema.nullable(),
});

export const daemonDiagnosticsSchema = z.object({
  coreHealth: z.string(),
  daemon: daemonDescriptorSchema.nullable(),
});

export const daemonSocketInfoSchema = z.object({
  path: z.string(),
  isFallback: z.boolean(),
});

export const accountSnapshotSchema = z.object({
  phase: z.enum(["signedOut", "signingIn", "signedIn", "failed"]),
  serviceOrigin: z.string(),
  serverHost: z.string(),
  official: z.boolean(),
  accountId: z.string(),
  accountName: z.string(),
  accountEmail: z.string(),
  provider: z.string(),
  failureCode: z.string(),
  linkedNoticeServer: z.string(),
  linkedNoticeAccount: z.string(),
  credentialSource: z.string().optional(),
  canManagePersonalAccessTokens: z.boolean().optional(),
  serviceSwitchError: z.string().optional(),
  relayOrigin: z.string().optional(),
  unreachedComputers: z.array(z.string()),
  hasCachedJwt: z.boolean(),
  jwtExpiresAtMs: z.number(),
  hasPendingConfirmation: z.boolean(),
  confirmId: z.number(),
  confirmActionKind: z.string(),
  confirmTitle: z.string(),
  confirmMessage: z.string(),
  confirmTarget: z.string(),
  confirmLabel: z.string(),
  confirmCancelLabel: z.string(),
  confirmDestructive: z.boolean(),
  revision: z.number(),
});

export type AccountSnapshot = z.infer<typeof accountSnapshotSchema>;

export const accountJwtSummarySchema = z.object({
  token: z.string(),
  accountId: z.string(),
  serviceOrigin: z.string(),
  issuedAtMs: z.number().nullable(),
  expiresAtMs: z.number(),
});

export type AccountJwtSummary = z.infer<typeof accountJwtSummarySchema>;

export const confirmationRecordSchema = z.object({
  id: z.number(),
  actionKind: z.string(),
  title: z.string(),
  message: z.string(),
  target: z.string(),
  confirmLabel: z.string(),
  cancelLabel: z.string(),
  destructive: z.boolean(),
  decision: z.string().nullable(),
});

export type ConfirmationRecord = z.infer<typeof confirmationRecordSchema>;

export const automationHealthSchema = z.object({
  protocol: z.literal("sigo.automation.v1"),
  pid: z.number(),
  appVersion: z.string(),
  runtimeReady: z.boolean(),
  signalRevision: z.number(),
  capabilities: z.array(z.string()),
});

export type AutomationHealth = z.infer<typeof automationHealthSchema>;

export const traySnapshotSchema = z.object({
  status: z.string(),
  labels: z.array(z.string()),
  items: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      enabled: z.boolean(),
      action: z.string(),
    }),
  ),
  clickedIds: z.array(z.string()),
});

export type TraySnapshot = z.infer<typeof traySnapshotSchema>;

const version = z.string();

const updateStateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("upToDate"), confirmed: z.boolean() }),
  z.object({ kind: z.literal("checking") }),
  z.object({ kind: z.literal("available"), version, selfInstall: z.boolean() }),
  z.object({ kind: z.literal("downloading"), version, percent: z.number() }),
  z.object({ kind: z.literal("preparing"), version }),
  z.object({ kind: z.literal("ready"), version }),
  z.object({ kind: z.literal("restarting"), version }),
  z.object({ kind: z.literal("failed"), step: z.enum(["check", "download", "install"]) }),
]);

export const updaterSnapshotSchema = z.object({
  state: updateStateSchema,
  currentVersion: version,
  requiredVersion: version.nullable(),
  justUpdated: z.boolean(),
  announce: z.boolean(),
  autoCheck: z.boolean(),
  disabled: z.boolean(),
  menuLabel: z.string(),
  menuEnabled: z.boolean(),
});

export type UpdaterSnapshot = z.infer<typeof updaterSnapshotSchema>;

export const updateHandoffSchema = z.object({
  targetVersion: z.string(),
  releaseNotesUrl: z.string(),
  route: z.string(),
  activeTab: z.string(),
  windowBounds: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .nullable()
    .optional(),
  silent: z.boolean(),
});

export type UpdateHandoff = z.infer<typeof updateHandoffSchema>;

export const webRightPanelSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("botHomeClosed") }),
  z.object({ kind: z.literal("botHomeOpen") }),
]);

const webTabSchema = z.object({
  tabId: z.string(),
  route: z.string(),
  title: z.string(),
  active: z.boolean(),
  rightPanel: webRightPanelSchema,
});

const webHostPhaseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dormant") }),
  z.object({ kind: z.literal("loading"), slow: z.boolean() }),
  z.object({ kind: z.literal("ready") }),
  z.object({
    kind: z.literal("failed"),
    reason: z.object({
      kind: z.enum(["originMissing", "bundleMissing", "unreachable", "crashed"]),
    }),
  }),
]);

export const webSurfaceSnapshotSchema = z.object({
  host: webHostPhaseSchema,
  presentation: z.object({ kind: z.enum(["workbench", "page", "peek"]) }),
  activeTabId: z.string(),
  activeRoute: z.string(),
  activeTitle: z.string(),
  mountedTabs: z.number(),
  openTabs: z.array(webTabSchema),
  peekTabId: z.string(),
  peekRoute: z.string(),
  peekTitle: z.string(),
  dialog: z.boolean(),
  rightPanel: webRightPanelSchema,
  behindRoute: z.string(),
  theme: z.string(),
  resolvedTheme: z.string(),
  density: z.string(),
  pageZoomPercent: z.number(),
  reducedMotion: z.boolean(),
  serviceOrigin: z.string(),
  accountId: z.string(),
  lastFocusTarget: z.string(),
  blockedBridgeCount: z.number(),
  blockedNavigationCount: z.number(),
  storeWipeCount: z.number(),
  lastWipedAccountId: z.string(),
  lastWipedStoreUuid: z.string(),
  revision: z.number(),
});

export type WebSurfaceSnapshot = z.infer<typeof webSurfaceSnapshotSchema>;

export const scratchSnapshotSchema = z.object({
  open: z.boolean(),
  phase: z.string(),
  paneId: z.string(),
  terminalId: z.string(),
  root: z.string(),
  name: z.string(),
  heading: z.string(),
  zoomed: z.boolean(),
  focusTarget: z.string(),
  pasteMenuEnabled: z.boolean(),
  searchCommandEnabled: z.boolean(),
  searchOpen: z.boolean(),
  observing: z.boolean(),
  pasteGeneration: z.number(),
  generation: z.number(),
  error: z.string(),
  recoveryAction: z.string(),
  rootSource: z.string(),
  spaceId: z.string(),
  foregroundBusy: z.boolean(),
  canOpen: z.boolean(),
  disabledReason: z.string(),
  needsSpace: z.boolean(),
  openAsPaneBusy: z.boolean(),
  heightRatio: z.number(),
  heightPx: z.number(),
  stageWidthPx: z.number(),
  stageHeightPx: z.number(),
  sheetWidthPx: z.number(),
  sheetHeightPx: z.number(),
  cols: z.number(),
  rows: z.number(),
  pendingInputBytes: z.number(),
  hasLiveSession: z.boolean(),
  revision: z.number(),
});

export type ScratchSnapshot = z.infer<typeof scratchSnapshotSchema>;

export const openAsPaneOutcomeSchema = z.object({
  ok: z.boolean(),
  spaceId: z.string(),
  tabId: z.string(),
  paneId: z.string(),
  terminalId: z.string(),
  error: z.string(),
  recoveryAction: z.string(),
});

export type OpenAsPaneOutcome = z.infer<typeof openAsPaneOutcomeSchema>;

export const guardedPasteOutcomeSchema = z.object({
  target: z.string(),
  status: z.string(),
  bytesSent: z.number(),
  generationAtStart: z.number(),
  generationAtCommit: z.number(),
  paste: z.unknown().nullable().optional(),
});

export type GuardedPasteOutcome = z.infer<typeof guardedPasteOutcomeSchema>;

export const screenRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export const windowPlacementSnapshotSchema = z.object({
  visible: z.boolean(),
  bounds: screenRectSchema.nullable(),
  cursor: z.object({ x: z.number(), y: z.number() }),
  workArea: screenRectSchema,
});

export type WindowPlacementSnapshot = z.infer<typeof windowPlacementSnapshotSchema>;

export const settingsWindowSnapshotSchema = z
  .object({
    windowNumber: z.number(),
    visible: z.boolean(),
    focused: z.boolean(),
    bounds: screenRectSchema,
    contentBounds: screenRectSchema,
    closable: z.boolean(),
    minimizable: z.boolean(),
    maximizable: z.boolean(),
    movable: z.boolean(),
  })
  .nullable();

export type SettingsWindowSnapshot = z.infer<typeof settingsWindowSnapshotSchema>;

export const windowLifecycleSnapshotSchema = z.object({
  open: z.boolean(),
  releases: z.number(),
  reopens: z.number(),
  activeWork: z.array(z.string()),
});

export type WindowLifecycleSnapshot = z.infer<typeof windowLifecycleSnapshotSchema>;

export const windowSizeSnapshotSchema = z.object({
  visible: z.boolean(),
  contentWidth: z.number(),
  contentHeight: z.number(),
  frameWidth: z.number(),
  frameHeight: z.number(),
  backingScaleFactor: z.number(),
  pixelWidth: z.number(),
  pixelHeight: z.number(),
});

export type WindowSizeSnapshot = z.infer<typeof windowSizeSnapshotSchema>;

export const windowScreenshotResultSchema = z.object({
  path: z.string().optional(),
  pngBase64: z.string().optional(),
  bytes: z.number(),
  pixelWidth: z.number(),
  pixelHeight: z.number(),
  scale: z.number(),
  method: z.enum(["composited", "drawn"]),
  region: screenRectSchema.nullable().optional(),
});

export type WindowScreenshotResult = z.infer<typeof windowScreenshotResultSchema>;
