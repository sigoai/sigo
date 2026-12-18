import {
  hostDaemonStatusSchema,
  type DaemonStartupFailure,
  type DaemonUnavailableReason,
  type DesktopDaemonHello,
  type DesktopDaemonState,
  type HostDaemonHolder,
} from "@sigo/environment/contract";

import type { DesktopProtoHelloResult } from "./daemon-protocol.ts";
import { UnixSocketSecurityError } from "./unix-socket-path.ts";

/**
 * State of Desktop's single Host daemon connection (ADR-0083). `graceDeadline` is in epoch milliseconds, and
 * `generation` increases with every negotiated socket.
 */
export type DaemonConnectionState =
  | { readonly status: "paused"; readonly startupHealth?: DaemonStartupFailure }
  | { readonly status: "connecting" }
  | {
      readonly status: "connected";
      readonly hello: DesktopProtoHelloResult;
      readonly generation: number;
    }
  | {
      readonly status: "reconnecting";
      readonly graceDeadline: number;
      readonly lastHello: DesktopProtoHelloResult;
    }
  | {
      readonly status: "incompatible";
      readonly updateTarget: "client" | "daemon";
      readonly daemonVersion?: string;
    }
  | {
      readonly status: "unavailable";
      readonly reason: DaemonUnavailableReason;
      readonly startupHealth?: DaemonStartupFailure;
    };

/** Wait before each attempt after the first; the last value repeats until a Host daemon answers. */
export const RECONNECT_DELAYS_MS = [10, 25, 50, 100, 200, 500, 1_000] as const;

export function reconnectDelay(attempt: number): number {
  return RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)] ?? 1_000;
}

/** Why a connection attempt failed, read from the error or any of its causes. */
export function unavailableReason(error: unknown): DaemonUnavailableReason {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof UnixSocketSecurityError)
      return cause.code === "missing" ? "not_running" : "unsafe_socket";
    if ("code" in cause) {
      if (cause.code === "ENOENT") return "not_running";
      if (cause.code === "ECONNREFUSED") return "refused";
    }
  }
  return "failed";
}

/** The negotiated `Hello` while the Host daemon is in service, including the silent reconnect grace period. */
export function servingHello(state: DaemonConnectionState): DesktopProtoHelloResult | undefined {
  if (state.status === "connected") return state.hello;
  return state.status === "reconnecting" ? state.lastHello : undefined;
}

/** The process that holds the state directory, as described by `Hello`. */
export function holderFromHello(
  hello: DesktopProtoHelloResult | undefined,
): HostDaemonHolder | undefined {
  const descriptor = hello?.raw.daemon;
  if (!descriptor) return undefined;
  const parsed = hostDaemonStatusSchema.safeParse({
    host: descriptor.host,
    pid: descriptor.pid,
    startedAt: descriptor.startedAtMs,
  });
  return parsed.success ? parsed.data : undefined;
}

function serializeHello({ raw }: DesktopProtoHelloResult): DesktopDaemonHello {
  return {
    protocolVersion: raw.protocolVersion,
    appVersion: raw.appVersion,
    features: [...raw.features],
    degraded: raw.degraded.map(({ module, code, message, recoveryAction }) => ({
      module,
      code,
      message,
      recoveryAction,
    })),
  };
}

/** Structured-clone-safe form of the state for the renderer. */
export function serializeDaemonState(state: DaemonConnectionState): DesktopDaemonState {
  switch (state.status) {
    case "connected":
      return { ...state, hello: serializeHello(state.hello) };
    case "reconnecting":
      return { ...state, lastHello: serializeHello(state.lastHello) };
    default:
      return state;
  }
}
