import type { WebToNativeInit } from "./codec.ts";
import {
  PaletteSearchItemKind,
  RightPanelState,
  SensitiveActionErrorCode,
  type NativeToWeb,
} from "./gen/sigo/desktop_bridge/v1/desktop_bridge_pb.ts";
import { toProtoDensity, toProtoTheme } from "./preferences.ts";
import {
  DesktopBridgeActionError,
  DesktopBridgeProtocolError,
  type DesktopBridgeDensity,
  type DesktopBridgeExplainerSummaryInput,
  type DesktopBridgeOpenLivePreviewInput,
  type DesktopBridgeOpenTerminalPaneInput,
  type DesktopBridgePaletteSearchItemKind,
  type DesktopBridgePaletteSearchResponseInput,
  type DesktopBridgeReportRightPanelInput,
  type DesktopBridgeReportWebRouteInput,
  type DesktopBridgeRightPanelState,
  type DesktopBridgeTheme,
  type DesktopBridgeUnsyncedChanges,
  type OwnerAccessActionInit,
} from "./types.ts";

export interface DesktopBridgeWebSurfaceSenders {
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
  reportWaitingMentions(waiting: boolean): void;
  searchEverywhere(query: string): void;
  reportFindInView(available: boolean): void;
  reportKeptMessages(count: number): void;
  reportUnsyncedChanges(input: DesktopBridgeUnsyncedChanges): void;
  requestDesktopUpdate(): void;
  respondPaletteSearch(input: DesktopBridgePaletteSearchResponseInput): void;
}

const RIGHT_PANEL_STATES = {
  none: RightPanelState.NONE,
  "bot-home-closed": RightPanelState.BOT_HOME_CLOSED,
  "bot-home-open": RightPanelState.BOT_HOME_OPEN,
} as const satisfies Record<DesktopBridgeRightPanelState, RightPanelState>;

function toProtoPaletteSearchItemKind(
  kind: DesktopBridgePaletteSearchItemKind,
): PaletteSearchItemKind {
  if (kind === "task") return PaletteSearchItemKind.TASK;
  if (kind === "project") return PaletteSearchItemKind.PROJECT;
  if (kind === "document") return PaletteSearchItemKind.DOCUMENT;
  return PaletteSearchItemKind.EXPLAINER;
}

export function createWebSurfaceSenders(
  sendRaw: (init: WebToNativeInit) => void,
  isDisposed: () => boolean,
): DesktopBridgeWebSurfaceSenders {
  return {
    openLivePreview({ environmentId, botId, attemptId, title, wake }) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "openLivePreview",
          value: { environmentId, botId, attemptId, title, wake },
        },
      });
    },
    openTerminalPane(input: DesktopBridgeOpenTerminalPaneInput) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "openTerminalPane",
          value: {
            environmentId: input.environmentId ?? "",
            terminalId: input.terminalId,
            coreId: input.coreId ?? "",
            peek: input.peek === true,
          },
        },
      });
    },
    reportWebRoute(input: DesktopBridgeReportWebRouteInput) {
      if (isDisposed()) return;
      sendRaw({
        requestId: input.requestId ?? "",
        payload: {
          case: "reportWebRoute",
          value: {
            tabId: input.tabId,
            route: input.route,
            title: input.title,
            peek: input.peek === true,
          },
        },
      });
    },
    reportRightPanel({ tabId, state }) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "reportRightPanel",
          value: { tabId, state: RIGHT_PANEL_STATES[state] },
        },
      });
    },
    updatePreferences(input: {
      readonly theme?: DesktopBridgeTheme | undefined;
      readonly density?: DesktopBridgeDensity | undefined;
      readonly reducedMotion?: boolean | undefined;
    }) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "updatePreferences",
          value: {
            theme: toProtoTheme(input.theme),
            density: toProtoDensity(input.density),
            ...(input.reducedMotion !== undefined && { reducedMotion: input.reducedMotion }),
          },
        },
      });
    },
    updateShortcuts(preferencesJson: string) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: { case: "updateShortcuts", value: { preferencesJson } },
      });
    },
    notifyWebSurfaceReady(route: string, mountedTabs: number) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: { case: "webSurfaceReady", value: { route, mountedTabs } },
      });
    },
    reportExplainerSummary(input: DesktopBridgeExplainerSummaryInput) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "reportExplainerSummary",
          value: {
            available: input.available,
            count: Math.max(0, Math.trunc(input.count)),
            hasUnread: input.available && input.hasUnread,
          },
        },
      });
    },
    searchEverywhere(query: string) {
      if (isDisposed()) return;
      sendRaw({ requestId: "", payload: { case: "searchEverywhere", value: { query } } });
    },
    reportFindInView(available: boolean) {
      if (isDisposed()) return;
      sendRaw({ requestId: "", payload: { case: "reportFindInView", value: { available } } });
    },
    reportWaitingMentions(waiting: boolean) {
      if (isDisposed()) return;
      sendRaw({ requestId: "", payload: { case: "reportWaitingMentions", value: { waiting } } });
    },
    reportUnsyncedChanges({ changes, syncStopped }: DesktopBridgeUnsyncedChanges) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: { case: "reportUnsyncedChanges", value: { changes, syncStopped } },
      });
    },
    reportKeptMessages(count: number) {
      if (isDisposed()) return;
      sendRaw({ requestId: "", payload: { case: "reportKeptMessages", value: { count } } });
    },
    requestDesktopUpdate() {
      if (isDisposed()) return;
      sendRaw({ requestId: "", payload: { case: "requestDesktopUpdate", value: {} } });
    },
    respondPaletteSearch(input: DesktopBridgePaletteSearchResponseInput) {
      if (isDisposed()) return;
      sendRaw({
        requestId: input.requestId,
        payload: {
          case: "paletteSearchResponse",
          value: {
            query: input.query,
            items: input.items.map((item) => ({
              kind: toProtoPaletteSearchItemKind(item.kind),
              id: item.id,
              title: item.title,
              subtitle: item.subtitle ?? "",
              route: item.route,
              workspaceId: item.workspaceId ?? "",
              workspaceName: item.workspaceName ?? "",
              unread: item.unread === true,
              labels: (item.labels ?? []).map(({ name, color }) => ({ name, color })),
            })),
          },
        },
      });
    },
  };
}

export async function dispatchOwnerAccessAction(
  request: (build: (requestId: string) => WebToNativeInit) => Promise<NativeToWeb>,
  environmentId: string,
  action: OwnerAccessActionInit,
): Promise<Uint8Array<ArrayBuffer>> {
  const reply = await request((requestId) => ({
    requestId,
    payload: {
      case: "ownerAccessAction",
      value: { environmentId, action },
    },
  }));
  if (reply.payload.case === "error") {
    throw new DesktopBridgeProtocolError(reply.payload.value.code, reply.payload.value.message);
  }
  if (reply.payload.case !== "ownerAccessAction") {
    throw new DesktopBridgeProtocolError(
      "unexpected_reply",
      "Unexpected reply for OwnerAccess action.",
    );
  }
  const response = reply.payload.value;
  if (response.outcome.case === "error") {
    throw new DesktopBridgeActionError(
      response.outcome.value.code,
      response.outcome.value.message,
      response.outcome.value.httpStatus,
    );
  }
  if (response.outcome.case !== "payloadJson") {
    throw new DesktopBridgeActionError(
      SensitiveActionErrorCode.SERVICE_ERROR,
      "Native host returned an empty OwnerAccess response.",
    );
  }
  const payload = new Uint8Array(response.outcome.value.byteLength);
  payload.set(response.outcome.value);
  return payload;
}
