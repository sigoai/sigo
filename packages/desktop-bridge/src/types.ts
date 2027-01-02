import type { MessageInitShape } from "@bufbuild/protobuf";

import type { WebToNativeInit } from "./codec.ts";
import type {
  OwnerAccessActionRequestSchema,
  SensitiveAccountActionRequestSchema,
  SensitiveAccountActionResponse,
  SensitiveActionErrorCode,
} from "./gen/sigo/desktop_bridge/v1/desktop_bridge_pb.ts";

export type DesktopBridgeAuthStatus = "pending" | "authenticated" | "signed_out";

export interface DesktopBridgeAccountSnapshot {
  readonly status: DesktopBridgeAuthStatus;
  readonly serviceOrigin: string | undefined;
  readonly accountId: string | undefined;
  readonly expiresAtMs: number | undefined;
  readonly hasToken: boolean;
}

export interface DesktopBridgeCreatedPersonalAccessToken {
  readonly id: string;
  readonly name: string;
  readonly displayPrefix: string;
  readonly expiresAt: number | null;
  readonly createdAt: number;
  readonly token: string;
}

export interface DesktopBridgeCreatePersonalAccessTokenInput {
  readonly name: string;
  readonly expiresInDays: number | null;
}

export class DesktopBridgeActionError extends Error {
  readonly code: SensitiveActionErrorCode;
  readonly httpStatus: number;

  constructor(code: SensitiveActionErrorCode, message: string, httpStatus: number = 0) {
    super(message || "Desktop sensitive action failed.");
    this.name = "DesktopBridgeActionError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class DesktopBridgeProtocolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message || `Desktop bridge error (${code}).`);
    this.name = "DesktopBridgeProtocolError";
    this.code = code;
  }
}

export interface DesktopBridgeTimers {
  readonly now: () => number;
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

export interface DesktopBridgeClientOptions {
  readonly serviceOrigin?: string | undefined;
  readonly refreshLeadMs?: number | undefined;
  readonly expirySkewMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly timers?: DesktopBridgeTimers | undefined;
}

export type SensitiveAccountActionInit = NonNullable<
  MessageInitShape<typeof SensitiveAccountActionRequestSchema>["action"]
>;

export type OwnerAccessActionInit = NonNullable<
  MessageInitShape<typeof OwnerAccessActionRequestSchema>["action"]
>;

export type DesktopBridgeCarrierEvent =
  | { readonly kind: "resetAll"; readonly reason: string }
  | { readonly kind: "opened"; readonly streamId: number }
  | { readonly kind: "data"; readonly streamId: number; readonly data: Uint8Array }
  | { readonly kind: "closed"; readonly streamId: number }
  | {
      readonly kind: "reset";
      readonly streamId: number;
      readonly statusCode: number;
      readonly domainCode: string;
      readonly message: string;
    };

export type DesktopBridgeTheme = "system" | "dark" | "light";
export type DesktopBridgeDensity = "comfortable" | "compact";

export interface DesktopBridgePreferences {
  readonly theme: DesktopBridgeTheme;
  readonly density: DesktopBridgeDensity;
  readonly reducedMotion: boolean;
}

export interface DesktopBridgeNavigateEvent {
  readonly requestId?: string | undefined;
  readonly tabId: string;
  readonly route: string;
  readonly activate: boolean;
  readonly peek: boolean;
}

export interface DesktopBridgeFocusEvent {
  readonly tabId: string;
  readonly restoreCaret: boolean;
  readonly generation: number;
  readonly route: string;
}

export interface DesktopBridgeFocusStateEvent {
  readonly pageFocused: boolean;
  readonly generation: number;
}

export interface DesktopBridgeShortcutsSyncEvent {
  readonly preferencesJson: string;
  readonly globalKeystrokes: readonly string[];
}

/** Changes on this device that the Service does not have yet. */
export interface DesktopBridgeUnsyncedChanges {
  readonly changes: number;
  /** This version can no longer sync, so they cannot be waited for. */
  readonly syncStopped: boolean;
}

/**
 * How far this copy of Desktop is on the way to its next version. `ready` waits for the restart, and
 * `off` means that updates are turned off on this computer.
 */
export type DesktopBridgeUpdate =
  | { readonly phase: "idle" | "checking" | "failed" | "up-to-date" | "off" }
  | { readonly phase: "preparing" | "ready" | "restarting"; readonly version: string }
  | { readonly phase: "downloading"; readonly version: string; readonly percent: number };

/** Names a Live Preview for Desktop to open; it never carries a URL or a grant (SIGO-1215). */
export interface DesktopBridgeOpenLivePreviewInput {
  readonly environmentId: string;
  readonly botId: string;
  /** The Attempt that delivered the result. */
  readonly attemptId: string;
  readonly title: string;
  readonly wake: boolean;
}

export interface DesktopBridgeOpenTerminalPaneInput {
  readonly environmentId?: string | undefined;
  readonly terminalId: string;
  readonly coreId?: string | undefined;
  readonly peek?: boolean | undefined;
}

export interface DesktopBridgeReportWebRouteInput {
  readonly requestId?: string | undefined;
  readonly tabId: string;
  readonly route: string;
  readonly title: string;
  readonly peek?: boolean | undefined;
}

/** What a page has at its right edge. `none` while it has no panel to show. */
export type DesktopBridgeRightPanelState = "none" | "bot-home-closed" | "bot-home-open";

export interface DesktopBridgeReportRightPanelInput {
  readonly tabId: string;
  readonly state: DesktopBridgeRightPanelState;
}

export interface DesktopBridgeExplainerSummaryInput {
  readonly available: boolean;
  readonly count: number;
  readonly hasUnread: boolean;
}

export type DesktopBridgePaletteSearchItemKind = "task" | "project" | "document" | "explainer";

export interface DesktopBridgePaletteSearchRequestEvent {
  readonly requestId: string;
  readonly query: string;
  readonly limit: number;
}

export interface DesktopBridgePaletteSearchLabelInput {
  readonly name: string;
  readonly color: string;
}

export interface DesktopBridgePaletteSearchResultItemInput {
  readonly kind: DesktopBridgePaletteSearchItemKind;
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly route: string;
  readonly workspaceId?: string | undefined;
  readonly workspaceName?: string | undefined;
  readonly unread?: boolean | undefined;
  /** The labels that the query was found in, when the title alone does not hold all of it. */
  readonly labels?: readonly DesktopBridgePaletteSearchLabelInput[] | undefined;
}

export interface DesktopBridgePaletteSearchResponseInput {
  readonly requestId: string;
  readonly query: string;
  readonly items: readonly DesktopBridgePaletteSearchResultItemInput[];
}

export interface DesktopBridgeClient {
  readonly serviceOrigin: string | undefined;
  getSnapshot(): DesktopBridgeAccountSnapshot;
  subscribe(listener: () => void): () => void;
  getAccountToken(options?: {
    readonly forceRefresh?: boolean | undefined;
    readonly serviceOrigin?: string | undefined;
  }): Promise<string | undefined>;
  requestNativeSignIn(reason: string, serviceOrigin?: string): void;
  requestSignOut(serviceOrigin?: string): void;
  createPersonalAccessToken(
    input: DesktopBridgeCreatePersonalAccessTokenInput,
    serviceOrigin?: string,
  ): Promise<DesktopBridgeCreatedPersonalAccessToken>;
  sendSensitiveAction(
    action: SensitiveAccountActionInit,
    serviceOrigin?: string,
  ): Promise<SensitiveAccountActionResponse>;
  sendOwnerAccessAction(
    environmentId: string,
    action: OwnerAccessActionInit,
  ): Promise<Uint8Array<ArrayBuffer>>;
  allocateCarrierStreamId(): number;
  sendCarrierFrame(message: WebToNativeInit): void;
  onCarrierEvent(listener: (event: DesktopBridgeCarrierEvent) => void): () => void;
  openLivePreview(input: DesktopBridgeOpenLivePreviewInput): void;
  openTerminalPane(input: DesktopBridgeOpenTerminalPaneInput): void;
  reportWebRoute(input: DesktopBridgeReportWebRouteInput): void;
  reportRightPanel(input: DesktopBridgeReportRightPanelInput): void;
  updatePreferences(input: {
    readonly theme?: DesktopBridgeTheme | undefined;
    readonly density?: DesktopBridgeDensity | undefined;
    readonly reducedMotion?: boolean | undefined;
  }): void;
  updateShortcuts(preferencesJson: string): void;
  notifyWebSurfaceReady(route: string, mountedTabs: number): void;
  reportExplainerSummary(input: DesktopBridgeExplainerSummaryInput): void;
  /** Whether somebody who mentioned the person waits, in any Workspace. */
  reportWaitingMentions(waiting: boolean): void;
  /** Opens the native Command palette on everything, with `query` already typed. */
  searchEverywhere(query: string): void;
  /** Whether the page in front has a Task list for `Find in view`. */
  reportFindInView(available: boolean): void;
  /** How many messages to Bots only this device has. Signing out deletes them. */
  reportKeptMessages(count: number): void;
  /** What an update of Desktop would leave behind. */
  reportUnsyncedChanges(input: DesktopBridgeUnsyncedChanges): void;
  /** Has native do the next step of its updater: check, download, or install and restart. */
  requestDesktopUpdate(): void;
  respondPaletteSearch(input: DesktopBridgePaletteSearchResponseInput): void;
  onNavigate(listener: (event: DesktopBridgeNavigateEvent) => void): () => void;
  onCloseTab(listener: (tabId: string) => void): () => void;
  onToggleRightPanel(listener: (tabId: string) => void): () => void;
  /** The page in front shall open `Find in view`. */
  readonly onFindInView: (listener: () => void) => () => void;
  onDesktopUpdate(listener: (update: DesktopBridgeUpdate) => void): () => void;
  /** The system browser came back from the sign-in to a connector. */
  onConnectorSignInReturned(listener: (answer: string) => void): () => void;
  /** The messages that only this page keeps shall be tried again. Comes also while nobody sees the page. */
  readonly onSendKeptMessages: (listener: () => void) => () => void;
  onSyncPreferences(listener: (prefs: DesktopBridgePreferences) => void): () => void;
  onSyncShortcuts(listener: (event: DesktopBridgeShortcutsSyncEvent) => void): () => void;
  onFocusSurface(listener: (event: DesktopBridgeFocusEvent) => void): () => void;
  onFocusState(listener: (event: DesktopBridgeFocusStateEvent) => void): () => void;
  onPaletteSearchRequest(
    listener: (event: DesktopBridgePaletteSearchRequestEvent) => void,
  ): () => void;
  dispose(): void;
}
