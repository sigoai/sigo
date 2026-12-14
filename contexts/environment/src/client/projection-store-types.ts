import type { AccessRefusal, WaitingApproval } from "@sigo/access/client";
import type { ApprovalStatus } from "@sigo/access/contract";

import type {
  ClientTransportScope,
  EnvironmentProjectionState,
  EnvironmentStreamEvent,
} from "../contract.ts";
import type { EnvironmentStreamRetryOptions } from "./stream-recovery.ts";

export type EnvironmentRefusal = AccessRefusal | "approval_denied";

export type EnvironmentProjectionStatus =
  | "connecting"
  | "ready"
  | "error"
  | "local_unauthorized"
  | "approval"
  | "refused"
  | "disconnected";

export interface EnvironmentApproval {
  readonly waiting: WaitingApproval;
  readonly environmentName: string;
}

export interface EnvironmentProjectionStoreState {
  readonly status: EnvironmentProjectionStatus;
  readonly transportScope: ClientTransportScope;
  readonly coreUnavailable: boolean;
  readonly projection: EnvironmentProjectionState | undefined;
  readonly approval: EnvironmentApproval | undefined;
  readonly refusal: EnvironmentRefusal | undefined;
  readonly updatedAt: number;
  readonly errorUpdatedAt: number;
  readonly disconnectedAt: number;
  readonly error: unknown;
  readonly streamDisconnected: boolean;
  readonly retryAttempt: number;
  readonly nextRetryAt: number | null;
  readonly recoveries: number;
  readonly renewing: boolean;
  readonly offlineSnapshotAt?: number;
}

export const INITIAL_ENVIRONMENT_PROJECTION: EnvironmentProjectionStoreState = {
  status: "connecting",
  transportScope: "reconnecting",
  coreUnavailable: false,
  projection: undefined,
  approval: undefined,
  refusal: undefined,
  updatedAt: 0,
  errorUpdatedAt: 0,
  disconnectedAt: 0,
  error: null,
  streamDisconnected: false,
  retryAttempt: 0,
  nextRetryAt: null,
  recoveries: 0,
  renewing: false,
};

type AccessOutcome =
  | { readonly kind: "joined" }
  | { readonly kind: "approval"; readonly approval: EnvironmentApproval }
  | { readonly kind: "refused"; readonly reason: EnvironmentRefusal };

export type ProjectionFailure =
  | Exclude<AccessOutcome, { kind: "joined" }>
  | {
      readonly kind: "unauthorized";
      readonly renew?: (signal: AbortSignal) => Promise<AccessOutcome>;
    }
  | { readonly kind: "core_unavailable" }
  | { readonly kind: "transport" }
  | { readonly kind: "update_required" };

export interface ProjectionTransport {
  readonly via: "local" | "relay";
  open(
    signal: AbortSignal,
  ): AsyncIterable<EnvironmentStreamEvent> | Promise<AsyncIterable<EnvironmentStreamEvent>>;
  classify?(error: unknown): ProjectionFailure | Promise<ProjectionFailure>;
  loadSnapshot?(
    signal: AbortSignal,
  ): Promise<{ event: EnvironmentStreamEvent; savedAt: number } | undefined>;
  pollApproval?(
    signal: AbortSignal,
    approval: EnvironmentApproval,
  ): Promise<ApprovalStatus | undefined>;
  probeAccess?(signal: AbortSignal): Promise<void>;
  onRefused?(reason: EnvironmentRefusal): void;
}

export interface StreamCoordinatorPort {
  start(handlers: {
    lead(signal: AbortSignal): void;
    receive(state: EnvironmentProjectionStoreState): void;
    reconnect(): void;
    current(): EnvironmentProjectionStoreState;
  }): StreamCoordinatorConnection;
}

export interface StreamCoordinatorConnection {
  publish(state: EnvironmentProjectionStoreState): void;
  requestReconnect(): void;
  dispose(): void;
}

export interface EnvironmentProjectionStoreOptions {
  readonly transport: ProjectionTransport;
  readonly coordinator?: StreamCoordinatorPort;
  readonly retention?: {
    readonly graceMs?: number;
    readonly preserveSnapshot?: boolean;
  };
  readonly onFirstRetain?: () => void;
  readonly onDispose?: () => void;
  readonly retry?: EnvironmentStreamRetryOptions;
  readonly approvalPollMs?: number;
  readonly probeTimeoutMs?: number;
}

export interface ProjectionView {
  getState(): EnvironmentProjectionStoreState;
  getInitialState(): EnvironmentProjectionStoreState;
  subscribe(
    listener: (
      state: EnvironmentProjectionStoreState,
      previous: EnvironmentProjectionStoreState,
    ) => void,
  ): () => void;
}
