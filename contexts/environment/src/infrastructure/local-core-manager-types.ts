import type { CoreRpcSession, CoreSessionErrorStage } from "@sigo/hc-rpc";

import type { DirectoryFreshness, LocalCoreConnectionState, LocalCoreStatus } from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";

export interface CoreIdentityChangedEvent {
  readonly path: string;
  readonly expectedCoreId: string;
  readonly actualCoreId: string | undefined;
  readonly generation: number;
}

export interface LocalCoreSessionOpenedEvent {
  readonly path: string;
  readonly session: CoreRpcSession;
  readonly generation: number;
  readonly recovered: boolean;
  readonly status: LocalCoreStatus;
}

export interface LocalCoreStatusChangedEvent {
  readonly path: string;
  readonly coreId: string | undefined;
  readonly status: LocalCoreStatus;
}

export interface LocalCoreManagerOptions {
  /** Single RPC timeout for directory read (`terminal.list`), defaults to 3000ms. */
  directoryTimeoutMs?: number;
  /** Inactivity duration before triggering an independent active probe (ms), defaults to 15000ms. */
  idleHeartbeatMs?: number;
  /** Independent active probe timeout (ms), defaults to 2000ms. */
  probeTimeoutMs?: number;
  /** Exponential backoff base delay for reconnects (ms), defaults to 1000ms. */
  reconnectBaseDelayMs?: number;
  /** Exponential backoff cap for reconnects (ms), defaults to 30000ms. */
  reconnectMaxDelayMs?: number;
  /** Reconnect backoff jitter ratio (0 to 1), defaults to 0.25. */
  reconnectJitterRatio?: number;
  /** Injectable PRNG (for unit tests). */
  random?: () => number;
  /** Injectable clock (for unit tests). */
  now?: () => number;
  /** Structured connection diagnostic callback (wired by Host daemon to `CoreLog.record`). */
  onDiagnostic?: (event: CoreLogRecordInput) => void;
  /** Notification callback when reconnect or probe detects a permanent `core.id` change. */
  onIdentityChanged?: (event: CoreIdentityChangedEvent) => void;
}

export interface ManagedDirectorySnapshot {
  readonly path: string;
  readonly session: CoreRpcSession;
  readonly coreId: string;
  readonly coreName: string | null;
  readonly directory: unknown;
  readonly status: LocalCoreStatus;
}

export interface CachedDirectory {
  readonly coreId: string;
  readonly coreName: string | null;
  readonly directory: unknown;
  readonly syncedAt: number;
}

export interface ManagedCoreEntry {
  readonly path: string;
  session: CoreRpcSession | undefined;
  connecting: Promise<CoreRpcSession> | undefined;
  reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  generation: number;
  expectedCoreId: string | undefined;
  identityLocked: boolean;
  hadConnected: boolean;
  state: LocalCoreConnectionState;
  freshness: DirectoryFreshness;
  attempt: number;
  nextRetryAt: number | null;
  lastRecoveredAt: number | null;
  lastDirectoryAll: CachedDirectory | undefined;
  lastDirectoryLive: CachedDirectory | undefined;
  lastProjectedAt: number | null;
  lastErrorStage: CoreSessionErrorStage | null;
  lastErrorCode: string | null;
}

export function readEnvPositiveInt(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}
