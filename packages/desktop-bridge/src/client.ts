import { decodeNativeToWeb, encodeWebToNative, type WebToNativeInit } from "./codec.ts";
import { createDesktopBridgeEventBus } from "./events.ts";
import {
  AccountTokenStatus,
  SensitiveActionErrorCode,
  type AccountTokenResponse,
  type NativeToWeb,
  type SensitiveAccountActionResponse,
} from "./gen/sigo/desktop_bridge/v1/desktop_bridge_pb.ts";
import {
  computeAccountTokenRefreshDelayMs,
  DEFAULT_BRIDGE_REQUEST_TIMEOUT_MS,
  DEFAULT_TOKEN_EXPIRY_SKEW_MS,
  DEFAULT_TOKEN_REFRESH_LEAD_MS,
  isAccountTokenUsable,
  type DesktopBridgeTransport,
} from "./protocol.ts";
import { createWebSurfaceSenders, dispatchOwnerAccessAction } from "./senders.ts";
import {
  DesktopBridgeActionError,
  DesktopBridgeProtocolError,
  type DesktopBridgeAccountSnapshot,
  type DesktopBridgeAuthStatus,
  type DesktopBridgeClient,
  type DesktopBridgeClientOptions,
  type DesktopBridgeTimers,
  type OwnerAccessActionInit,
  type SensitiveAccountActionInit,
} from "./types.ts";

interface PendingRequest {
  readonly resolve: (reply: NativeToWeb) => void;
  readonly reject: (error: Error) => void;
  readonly timeout: unknown;
}

const DEFAULT_TIMERS: DesktopBridgeTimers = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function toSafeNumber(value: bigint): number {
  const num = Number(value);
  return Number.isSafeInteger(num) ? num : 0;
}

function buildSnapshot(state: {
  status: DesktopBridgeAuthStatus;
  serviceOrigin: string | undefined;
  accountId: string | undefined;
  token: string | undefined;
  expiresAtMs: number | undefined;
}): DesktopBridgeAccountSnapshot {
  return {
    status: state.status,
    serviceOrigin: state.serviceOrigin,
    accountId: state.accountId,
    expiresAtMs: state.expiresAtMs,
    hasToken: Boolean(state.token),
  };
}

/**
 * Pure, React-free client for the `sigo.desktop_bridge.v1` protobuf bridge.
 * Holds the 15-minute Account JWT strictly in memory, schedules proactive refresh before expiry,
 * deduplicates concurrent token requests, and dispatches native-mediated sensitive actions.
 */
export function createDesktopBridgeClient(
  transport: DesktopBridgeTransport,
  options: DesktopBridgeClientOptions = {},
): DesktopBridgeClient {
  const timers = options.timers ?? DEFAULT_TIMERS;
  const refreshLeadMs = options.refreshLeadMs ?? DEFAULT_TOKEN_REFRESH_LEAD_MS;
  const expirySkewMs = options.expirySkewMs ?? DEFAULT_TOKEN_EXPIRY_SKEW_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_BRIDGE_REQUEST_TIMEOUT_MS;
  const defaultServiceOrigin = options.serviceOrigin ?? transport.serviceOrigin;

  let disposed = false;
  let nextRequestSeq = 0;
  let nextCarrierStreamId = 0;
  let refreshTimer: unknown = undefined;
  const tokenRequests = new Map<string, { force: boolean; result: Promise<string | undefined> }>();

  const state: {
    status: DesktopBridgeAuthStatus;
    serviceOrigin: string | undefined;
    accountId: string | undefined;
    token: string | undefined;
    expiresAtMs: number | undefined;
  } = {
    status: "pending",
    serviceOrigin: defaultServiceOrigin,
    accountId: undefined,
    token: undefined,
    expiresAtMs: undefined,
  };
  let snapshot: DesktopBridgeAccountSnapshot = buildSnapshot(state);

  const listeners = new Set<() => void>();
  const events = createDesktopBridgeEventBus();
  const pending = new Map<string, PendingRequest>();

  function emitSnapshot() {
    snapshot = buildSnapshot(state);
    for (const listener of listeners) listener();
  }

  function clearRefreshTimer() {
    if (refreshTimer !== undefined) {
      timers.clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
  }

  function scheduleProactiveRefresh(expiresAtMs: number, serviceOrigin: string | undefined) {
    clearRefreshTimer();
    if (disposed || expiresAtMs <= 0) return;
    const delayMs = computeAccountTokenRefreshDelayMs(expiresAtMs, timers.now(), refreshLeadMs);
    refreshTimer = timers.setTimeout(() => {
      refreshTimer = undefined;
      if (disposed || state.status !== "authenticated") return;
      void getAccountToken(true, serviceOrigin).catch(() => {
        // Keep the existing in-memory token until it expires or a subsequent request retries.
      });
    }, delayMs);
  }

  function applyTokenResponse(response: AccountTokenResponse) {
    const origin = response.serviceOrigin || state.serviceOrigin || defaultServiceOrigin;
    if (
      response.status === AccountTokenStatus.AUTHENTICATED &&
      response.token.length > 0 &&
      response.expiresAtMs > 0n
    ) {
      tokenRequests.clear();
      const expiresAtMs = toSafeNumber(response.expiresAtMs);
      state.status = "authenticated";
      state.serviceOrigin = origin;
      state.accountId = response.accountId || undefined;
      state.token = response.token;
      state.expiresAtMs = expiresAtMs;
      scheduleProactiveRefresh(expiresAtMs, origin);
      emitSnapshot();
      return;
    }
    applySessionCleared(origin ?? "");
  }

  function applySessionCleared(serviceOrigin: string) {
    tokenRequests.clear();
    clearRefreshTimer();
    state.status = "signed_out";
    if (serviceOrigin) state.serviceOrigin = serviceOrigin;
    state.accountId = undefined;
    state.token = undefined;
    state.expiresAtMs = undefined;
    events.resetCarriers("signed_out");
    emitSnapshot();
  }

  function sendRaw(message: WebToNativeInit) {
    if (disposed) throw new DesktopBridgeProtocolError("disposed", "Desktop bridge is disposed.");
    transport.send(encodeWebToNative(message));
  }

  function request(build: (requestId: string) => WebToNativeInit): Promise<NativeToWeb> {
    if (disposed) {
      return Promise.reject(
        new DesktopBridgeProtocolError("disposed", "Desktop bridge is disposed."),
      );
    }
    nextRequestSeq += 1;
    const requestId = `req-${nextRequestSeq}`;
    return new Promise<NativeToWeb>((resolve, reject) => {
      const timeout = timers.setTimeout(() => {
        pending.delete(requestId);
        reject(new DesktopBridgeProtocolError("timeout", "Desktop bridge request timed out."));
      }, requestTimeoutMs);
      pending.set(requestId, { resolve, reject, timeout });
      try {
        sendRaw(build(requestId));
      } catch (error) {
        timers.clearTimeout(timeout);
        pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function getAccountToken(
    forceRefresh: boolean,
    serviceOrigin: string | undefined,
  ): Promise<string | undefined> {
    const targetOrigin = serviceOrigin ?? state.serviceOrigin ?? defaultServiceOrigin ?? "";
    const existing = tokenRequests.get(targetOrigin);
    if (existing && (!forceRefresh || existing.force)) return existing.result;
    if (
      !forceRefresh &&
      (!targetOrigin || targetOrigin === state.serviceOrigin) &&
      state.status === "authenticated" &&
      state.token &&
      state.expiresAtMs !== undefined &&
      isAccountTokenUsable(state.expiresAtMs, timers.now(), expirySkewMs)
    ) {
      return Promise.resolve(state.token);
    }
    const run: Promise<string | undefined> = request((requestId) => ({
      requestId,
      payload: {
        case: "requestAccountToken",
        value: { serviceOrigin: targetOrigin, forceRefresh },
      },
    }))
      .then((reply) => {
        if (reply.payload.case === "accountToken") {
          const response = reply.payload.value;
          if (targetOrigin && response.serviceOrigin !== targetOrigin) {
            throw new DesktopBridgeProtocolError(
              "origin_mismatch",
              "Desktop returned a token for another Service.",
            );
          }
          const current = tokenRequests.get(targetOrigin);
          // Only the current request may update the cache. A newer request, native push or
          // sign-out has already superseded any other response.
          if (current?.result === run) applyTokenResponse(response);
          else if (current) return current.result;
          return !targetOrigin || state.serviceOrigin === targetOrigin ? state.token : undefined;
        }
        if (reply.payload.case === "sessionCleared") return undefined;
        if (reply.payload.case === "error") {
          throw new DesktopBridgeProtocolError(
            reply.payload.value.code,
            reply.payload.value.message,
          );
        }
        throw new DesktopBridgeProtocolError(
          "unexpected_reply",
          "Unexpected reply for Account token request.",
        );
      })
      .finally(() => {
        if (tokenRequests.get(targetOrigin)?.result === run) tokenRequests.delete(targetOrigin);
      });

    tokenRequests.set(targetOrigin, { force: forceRefresh, result: run });
    return run;
  }

  const unsubscribe = transport.subscribe((bytes) => {
    if (disposed) return;
    let envelope: NativeToWeb;
    try {
      envelope = decodeNativeToWeb(bytes);
    } catch {
      // Ignore malformed frames on the bridge channel.
      return;
    }
    if (envelope.payload.case === "accountToken") {
      // Replies are checked against their original request before they can update the cache.
      if (!envelope.requestId) applyTokenResponse(envelope.payload.value);
    } else if (envelope.payload.case === "sessionCleared") {
      applySessionCleared(envelope.payload.value.serviceOrigin);
    } else {
      events.dispatch(envelope);
    }
    if (envelope.requestId) {
      const entry = pending.get(envelope.requestId);
      if (entry) {
        pending.delete(envelope.requestId);
        timers.clearTimeout(entry.timeout);
        entry.resolve(envelope);
      }
    }
  });

  async function sendSensitiveAction(
    action: SensitiveAccountActionInit,
    serviceOrigin?: string,
  ): Promise<SensitiveAccountActionResponse> {
    const targetOrigin = serviceOrigin ?? state.serviceOrigin ?? defaultServiceOrigin ?? "";
    const reply = await request((requestId) => ({
      requestId,
      payload: {
        case: "sensitiveAccountAction",
        value: { serviceOrigin: targetOrigin, action },
      },
    }));
    if (reply.payload.case === "error") {
      throw new DesktopBridgeProtocolError(reply.payload.value.code, reply.payload.value.message);
    }
    if (reply.payload.case !== "sensitiveAccountAction") {
      throw new DesktopBridgeProtocolError(
        "unexpected_reply",
        "Unexpected reply for sensitive account action.",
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
    return response;
  }

  function sendOwnerAccessAction(
    environmentId: string,
    action: OwnerAccessActionInit,
  ): Promise<Uint8Array<ArrayBuffer>> {
    return dispatchOwnerAccessAction(request, environmentId, action);
  }

  return {
    serviceOrigin: defaultServiceOrigin,
    getSnapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getAccountToken(reqOptions = {}) {
      return getAccountToken(reqOptions.forceRefresh ?? false, reqOptions.serviceOrigin);
    },
    requestNativeSignIn(reason, serviceOrigin) {
      if (disposed) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "requestNativeSignIn",
          value: {
            serviceOrigin: serviceOrigin ?? state.serviceOrigin ?? defaultServiceOrigin ?? "",
            reason,
          },
        },
      });
    },
    requestSignOut(serviceOrigin) {
      const origin = serviceOrigin ?? state.serviceOrigin ?? defaultServiceOrigin ?? "";
      applySessionCleared(origin);
      if (disposed) return;
      sendRaw({
        requestId: "",
        payload: { case: "requestSignOut", value: { serviceOrigin: origin } },
      });
    },
    async createPersonalAccessToken(input, serviceOrigin) {
      const response = await sendSensitiveAction(
        {
          case: "createPersonalAccessToken",
          value: {
            name: input.name,
            ...(input.expiresInDays !== null && { expiresInDays: input.expiresInDays }),
          },
        },
        serviceOrigin,
      );
      if (response.outcome.case !== "createdPersonalAccessToken") {
        throw new DesktopBridgeActionError(
          SensitiveActionErrorCode.SERVICE_ERROR,
          "Native host returned an unexpected response for Personal access token creation.",
        );
      }
      const created = response.outcome.value;
      return {
        id: created.id,
        name: created.name,
        displayPrefix: created.displayPrefix,
        expiresAt: created.expiresAtMs === undefined ? null : toSafeNumber(created.expiresAtMs),
        createdAt: toSafeNumber(created.createdAtMs),
        token: created.token,
      };
    },
    sendSensitiveAction,
    sendOwnerAccessAction,
    allocateCarrierStreamId() {
      nextCarrierStreamId += 1;
      return nextCarrierStreamId;
    },
    sendCarrierFrame(message) {
      sendRaw(message);
    },
    onCarrierEvent(listener) {
      return events.onCarrierEvent(listener);
    },
    ...createWebSurfaceSenders(sendRaw, () => disposed),
    onNavigate(listener) {
      return events.onNavigate(listener);
    },
    onCloseTab(listener) {
      return events.onCloseTab(listener);
    },
    onSyncPreferences(listener) {
      return events.onSyncPreferences(listener);
    },
    onSyncShortcuts(listener) {
      return events.onSyncShortcuts(listener);
    },
    onToggleRightPanel: (listener) => events.onToggleRightPanel(listener),
    onFindInView: (listener) => events.onFindInView(listener),
    onDesktopUpdate: (listener) => events.onDesktopUpdate(listener),
    onConnectorSignInReturned: (listener) => events.onConnectorSignInReturned(listener),
    onSendKeptMessages: (listener) => events.onSendKeptMessages(listener),
    onFocusSurface: (listener) => events.onFocusSurface(listener),
    onFocusState: (listener) => events.onFocusState(listener),
    onPaletteSearchRequest: (listener) => events.onPaletteSearchRequest(listener),
    dispose() {
      if (disposed) return;
      disposed = true;
      tokenRequests.clear();
      clearRefreshTimer();
      unsubscribe();
      for (const [id, entry] of pending) {
        timers.clearTimeout(entry.timeout);
        entry.reject(new DesktopBridgeProtocolError("disposed", "Desktop bridge was disposed."));
        pending.delete(id);
      }
      state.token = undefined;
      state.expiresAtMs = undefined;
      listeners.clear();
      events.resetCarriers("disposed");
      events.clear();
    },
  };
}
