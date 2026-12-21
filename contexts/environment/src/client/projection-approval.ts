import {
  INITIAL_ENVIRONMENT_PROJECTION,
  type EnvironmentApproval,
  type EnvironmentProjectionStoreOptions,
  type EnvironmentProjectionStoreState,
  type EnvironmentRefusal,
  type ProjectionFailure,
} from "./projection-store-types.ts";
import { EnvironmentUpdateRequired } from "./protocol-session.ts";
import { DEFAULT_APPROVAL_POLL_MS } from "./stream-recovery.ts";

export async function pollProjectionApproval(
  approval: EnvironmentApproval,
  signal: AbortSignal,
  options: {
    transport: EnvironmentProjectionStoreOptions["transport"];
    interval: number | undefined;
    publish(state: EnvironmentProjectionStoreState): void;
    wait(delay: number, signal: AbortSignal): Promise<boolean>;
    classify(error: unknown): Promise<ProjectionFailure>;
  },
): Promise<EnvironmentRefusal | EnvironmentUpdateRequired | undefined> {
  let expiresAt = approval.waiting.expiresAt;
  while (!signal.aborted) {
    options.publish({
      ...INITIAL_ENVIRONMENT_PROJECTION,
      status: "approval",
      transportScope: "unauthorized",
      approval: { ...approval, waiting: { ...approval.waiting, expiresAt } },
      updatedAt: Date.now(),
      streamDisconnected: true,
    });
    await options.wait(options.interval ?? DEFAULT_APPROVAL_POLL_MS, signal);
    if (signal.aborted) return undefined;
    try {
      const status = await options.transport.pollApproval?.(signal, approval);
      if (!status || status.state === "approved" || status.state === "expired") return undefined;
      if (status.state === "denied") return "approval_denied";
      if (status.state === "revoked") return "device_revoked";
      expiresAt = status.expiresAt;
    } catch (error) {
      if (error instanceof EnvironmentUpdateRequired) return error;
      const result = await options.classify(error);
      if (result.kind === "unauthorized") return "grant_rejected";
      if (result.kind === "refused") return result.reason;
    }
  }
  return undefined;
}
