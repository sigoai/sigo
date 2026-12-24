import {
  ownerDevicesSchema,
  type OwnerAccessAction,
  type OwnerDevices,
} from "@sigo/access/contract";
import { createDaemonRpcSession, DaemonRpcError, type StatusCode } from "@sigo/daemon-protocol";
import {
  createDesktopCarrierOpener,
  type DesktopCarrierOpener,
  type OwnerAccessActionInit,
} from "@sigo/desktop-bridge";
import type { Stream, StreamOptions } from "@sigo/secure-channel";

import { isWebGateError } from "../environment/channel-worker-bridge.ts";
import type { EnvironmentClient, EnvironmentTarget } from "../environment/environment-api.ts";
import type { DesktopHost } from "./desktop-host.ts";

let activeDesktopHost: DesktopHost | undefined;

/** Registers the active `host: "desktop"` controller so `environment-api.ts` shares its bridge client. */
export function registerActiveDesktopHost(host: DesktopHost): void {
  activeDesktopHost = host;
}

/** Clears the active `host: "desktop"` registration when disposed. */
export function unregisterActiveDesktopHost(host: DesktopHost): void {
  if (activeDesktopHost === host) {
    activeDesktopHost = undefined;
  }
}

/** Returns the currently registered `DesktopHost`, if running inside a native Web surface. */
export function getActiveDesktopHost(): DesktopHost | undefined {
  return activeDesktopHost;
}

/**
 * Creates a `createDaemonRpcSession`-compatible stream opener backed by the native Desktop
 * `sigo.desktop_bridge.v1` Environment carrier.
 *
 * Maps `CarrierStreamReset` into real `DaemonRpcError` instances so `@sigo/daemon-protocol`
 * preserves default-deny `PERMISSION_DENIED` / `carrier_service_denied` errors without wrapping
 * them as `EnvironmentRequestUnsent`.
 */
export function createDesktopHostCarrierOpener(
  desktopHost: DesktopHost,
  environmentId: string,
): DesktopCarrierOpener & {
  open(options: StreamOptions, signal: AbortSignal): Promise<Stream>;
} {
  return createDesktopCarrierOpener({
    client: desktopHost.client,
    environmentId,
    createError: (statusCode, domainCode, message) =>
      new DaemonRpcError(statusCode as StatusCode, domainCode, message),
  });
}

/** Reads Local-owner devices via typed `OwnerAccessActionRequest` (never the raw carrier). */
export async function listDesktopOwnerDevices(
  desktopHost: DesktopHost,
  environmentId: string = "",
): Promise<OwnerDevices> {
  const bytes = await desktopHost.client.sendOwnerAccessAction(environmentId, {
    case: "listOwnerDevices",
    value: {},
  });
  const text = new TextDecoder().decode(bytes);
  return ownerDevicesSchema.parse(JSON.parse(text));
}

function toOwnerAccessActionInit(action: OwnerAccessAction): OwnerAccessActionInit {
  if (action.action === "policy") {
    return {
      case: "setOwnerPolicy",
      value: { policy: action.policy },
    };
  }
  switch (action.action) {
    case "approve":
      return {
        case: "approveOwnerDevice",
        value: {
          deviceId: action.deviceId,
          expectedCode: "",
          hasExpectedApproval: false,
          expectedExpiresAtMs: 0n,
        },
      };
    case "deny":
      return { case: "denyOwnerDevice", value: { deviceId: action.deviceId } };
    case "confirm":
      return { case: "confirmOwnerDevice", value: { deviceId: action.deviceId } };
    case "revoke":
      return { case: "revokeOwnerDevice", value: { deviceId: action.deviceId } };
    case "restore":
      return { case: "restoreOwnerDevice", value: { deviceId: action.deviceId } };
  }
}

/**
 * Applies a mutating Local-owner device action via typed `OwnerAccessActionRequest`, which shows
 * a native confirmation dialog (`ConfirmationBroker`) before calling the Host daemon.
 */
export async function applyDesktopOwnerAccessAction(
  desktopHost: DesktopHost,
  action: OwnerAccessAction,
  environmentId: string = "",
): Promise<void> {
  await desktopHost.client.sendOwnerAccessAction(environmentId, toOwnerAccessActionInit(action));
}

function directChannelDisabledError(): Error {
  return new Error(
    "Desktop Web surface routes Environment RPCs through the Rust carrier; direct TS Secure channels are disabled.",
  );
}

function idleTopicStream(signal: AbortSignal): AsyncIterable<never> {
  return {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (!signal.aborted) {
            await new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => resolve(), { once: true });
            });
          }
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/** Creates an `EnvironmentClient` backed strictly by the native Rust carrier (no TS Secure channel). */
export function createDesktopCarrierEnvironmentClient(
  desktopHost: DesktopHost,
  target: EnvironmentTarget,
  verification?: AbortSignal,
): EnvironmentClient {
  const opener = createDesktopHostCarrierOpener(desktopHost, target.environmentId);
  const rpcSession = createDaemonRpcSession({
    open: (options, signal) => opener.open(options, signal),
    isGateError: isWebGateError,
    ...(verification && { signal: verification }),
  });

  return {
    target,
    access: undefined,
    connection: undefined,
    rpc: rpcSession.rpc,
    connectedRpc: rpcSession.rpc,
    channel: () => Promise.reject(directChannelDisabledError()),
    backgroundChannel: () => Promise.reject(directChannelDisabledError()),
    prewarm() {
      // Rust owns the Environment connection lifecycle; Web surface never prewarms a TS channel.
    },
    retainRoute() {
      return () => undefined;
    },
    topic(_topic, signal) {
      return idleTopicStream(signal);
    },
  };
}
