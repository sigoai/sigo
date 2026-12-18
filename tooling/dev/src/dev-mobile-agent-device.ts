import {
  acquireDevMobileDeviceLock,
  checkAgentDeviceClaim,
  claimDevMobileSession,
  closeDevMobileSession,
  createDevMobileSessionIdentity,
  DevMobileOwnershipError,
  listAgentDeviceSessions,
  releaseDevMobileDeviceLock,
  shouldUseAgentDeviceSession,
  type DeviceLockHandle,
  type DevMobileSessionIdentity,
  type ProcessRunner,
} from "./dev-mobile-agent-session.ts";
import type { MobileTarget } from "./dev-mobile-targets.ts";

export * from "./dev-mobile-agent-session.ts";
export * from "./dev-mobile-session-metadata.ts";

import {
  readDevMobileSessionRecord as readSessionRecord,
  evaluateExistingSessionOwnership as evaluateSessionOwnership,
  removeDevMobileSessionRecord as removeSessionRecord,
  writeDevMobileSessionRecord as writeSessionRecord,
  type DevMobileSessionRecord as SessionRecord,
} from "./dev-mobile-session-metadata.ts";

// Orchestrates the outer directory lock, agent-device device claim/session lifecycle, session
// naming, ownership verification, and cleanup for `pnpm dev:mobile`. All side effects go through
// an injectable ProcessRunner so ordering and failure cleanup are unit-testable.

export interface DevMobileSessionLease {
  readonly session: string;
  readonly claimed: boolean;
  readonly reused: boolean;
}

export interface DevMobileOwnershipContext {
  readonly identity: DevMobileSessionIdentity;
  readonly lease: DevMobileSessionLease;
  /** Aborted by SIGINT/SIGTERM while the ownership lock is held. */
  readonly signal: AbortSignal;
}

export interface DevMobileOwnershipOptions<T> {
  readonly target: MobileTarget;
  readonly checkoutRoot: string;
  readonly stateDir: string;
  readonly lockScriptPath: string;
  readonly runner: ProcessRunner;
  readonly pid?: number;
  readonly command?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly log?: (message: string) => void;
  readonly now?: () => Date;
  readonly realpath?: (path: string) => string;
  readonly run: (context: DevMobileOwnershipContext) => Promise<T> | T;
}

export interface DevMobileOwnershipResult<T> {
  readonly result: T;
  readonly identity: DevMobileSessionIdentity;
  readonly lease: DevMobileSessionLease;
  readonly releaseCommand?: string;
}

function buildSessionRecord(options: {
  identity: DevMobileSessionIdentity;
  target: MobileTarget;
  now: () => Date;
}): SessionRecord {
  return {
    version: 1,
    owner: "dev-mobile",
    session: options.identity.session,
    ownerLabel: options.identity.ownerLabel,
    checkoutRoot: options.identity.checkoutRealpath,
    checkoutHash: options.identity.checkoutHash,
    platform: options.target.platform,
    targetId: options.target.id,
    deviceHash: options.identity.deviceHash,
    updatedAt: options.now().toISOString(),
  };
}

function claimExistingSession(options: {
  target: MobileTarget;
  checkoutRoot: string;
  stateDir: string;
  runner: ProcessRunner;
  env: NodeJS.ProcessEnv;
  identity: DevMobileSessionIdentity;
  now: () => Date;
}): DevMobileSessionLease {
  const sessions = listAgentDeviceSessions({
    runner: options.runner,
    cwd: options.checkoutRoot,
    env: options.env,
  });
  const record = readSessionRecord(options.stateDir, options.identity.session);
  const decision = evaluateSessionOwnership({
    identity: options.identity,
    target: options.target,
    sessions,
    ...(record !== undefined ? { record } : {}),
  });
  if (decision.status === "conflict") {
    throw new DevMobileOwnershipError(decision.message);
  }
  if (decision.status === "reuse") {
    writeSessionRecord(
      options.stateDir,
      buildSessionRecord({
        identity: options.identity,
        target: options.target,
        now: options.now,
      }),
    );
    return { session: options.identity.session, claimed: true, reused: true };
  }
  claimDevMobileSession({
    runner: options.runner,
    cwd: options.checkoutRoot,
    env: options.env,
    target: options.target,
    session: options.identity.session,
  });
  writeSessionRecord(
    options.stateDir,
    buildSessionRecord({
      identity: options.identity,
      target: options.target,
      now: options.now,
    }),
  );
  return { session: options.identity.session, claimed: true, reused: false };
}

function cleanupClaimedSession(options: {
  stateDir: string;
  checkoutRoot: string;
  runner: ProcessRunner;
  env: NodeJS.ProcessEnv;
  session: string;
  log: (message: string) => void;
}): void {
  try {
    closeDevMobileSession({
      runner: options.runner,
      cwd: options.checkoutRoot,
      env: options.env,
      session: options.session,
    });
    removeSessionRecord(options.stateDir, options.session);
  } catch (cleanupError) {
    options.log(
      `Warning: failed to close owned agent-device session ${options.session} during cleanup: ${
        cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
      }`,
    );
  }
}

/**
 * Hold the shared directory lock around claim -> probe/build/install/launch. The lock is always
 * released after the lifecycle settles. The manual-handoff agent-device session stays open on
 * success; on failure only a session this run owns is closed before releasing the lock.
 */
export async function withDevMobileDeviceOwnership<T>(
  options: DevMobileOwnershipOptions<T>,
): Promise<DevMobileOwnershipResult<T>> {
  const identity = createDevMobileSessionIdentity({
    checkoutRoot: options.checkoutRoot,
    platform: options.target.platform,
    targetId: options.target.id,
    ...(options.realpath !== undefined ? { realpath: options.realpath } : {}),
  });
  const log = options.log ?? (() => undefined);
  const now = options.now ?? (() => new Date());
  const env = options.env ?? process.env;
  const controller = new AbortController();
  let interruptedSignal: NodeJS.Signals | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    if (interruptedSignal !== undefined) return;
    interruptedSignal = signal;
    controller.abort();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const removeSignalListeners = () => {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  };

  let lock: DeviceLockHandle | undefined;
  let lease: DevMobileSessionLease = {
    session: identity.session,
    claimed: false,
    reused: false,
  };
  let outcome:
    | { readonly ok: true; readonly value: DevMobileOwnershipResult<T> }
    | { readonly ok: false; readonly error: unknown };
  try {
    lock = acquireDevMobileDeviceLock({
      runner: options.runner,
      lockScriptPath: options.lockScriptPath,
      cwd: options.checkoutRoot,
      deviceId: options.target.id,
      owner: identity.ownerLabel,
      pid: options.pid ?? process.pid,
      ...(options.command !== undefined ? { command: options.command } : {}),
      env,
    });
    if (interruptedSignal !== undefined) {
      throw new DevMobileOwnershipError(`dev:mobile interrupted by ${interruptedSignal}`);
    }
    if (shouldUseAgentDeviceSession(options.target)) {
      lease = claimExistingSession({
        target: options.target,
        checkoutRoot: options.checkoutRoot,
        stateDir: options.stateDir,
        runner: options.runner,
        env,
        identity,
        now,
      });
    } else {
      const claim = checkAgentDeviceClaim({
        runner: options.runner,
        cwd: options.checkoutRoot,
        env,
        targetId: options.target.id,
      });
      if (claim.status === "claimed") {
        const blockedBy = claim.blockedBy === undefined ? "" : ` (${claim.blockedBy})`;
        throw new DevMobileOwnershipError(
          `Device ${options.target.id} is already claimed by ${claim.holder}${blockedBy}; refusing devicectl launch. Close the owning session before retrying.`,
        );
      }
      if (claim.status === "unknown") {
        throw new DevMobileOwnershipError(
          `Unable to verify agent-device claim for device ${options.target.id}: ${claim.reason}. Refusing devicectl launch.`,
        );
      }
    }

    const result = await options.run({ identity, lease, signal: controller.signal });
    if (interruptedSignal !== undefined) {
      throw new DevMobileOwnershipError(`dev:mobile interrupted by ${String(interruptedSignal)}`);
    }
    if (lease.claimed) {
      writeSessionRecord(
        options.stateDir,
        buildSessionRecord({ identity, target: options.target, now }),
      );
    }
    outcome = {
      ok: true,
      value: {
        result,
        identity,
        lease,
        ...(lease.claimed
          ? { releaseCommand: `pnpm exec agent-device close --session ${identity.session}` }
          : {}),
      },
    };
  } catch (error) {
    if (lease.claimed) {
      cleanupClaimedSession({
        stateDir: options.stateDir,
        checkoutRoot: options.checkoutRoot,
        runner: options.runner,
        env,
        session: identity.session,
        log,
      });
    }
    outcome = { ok: false, error };
  }

  let releaseError: unknown;
  if (lock !== undefined) {
    try {
      releaseDevMobileDeviceLock({
        runner: options.runner,
        lockScriptPath: options.lockScriptPath,
        cwd: options.checkoutRoot,
        token: lock.token,
        env,
      });
    } catch (error) {
      releaseError = error;
    }
  }
  removeSignalListeners();
  if (interruptedSignal !== undefined) {
    process.kill(process.pid, interruptedSignal);
    throw new DevMobileOwnershipError(`dev:mobile interrupted by ${interruptedSignal}`);
  }
  if (releaseError !== undefined) {
    if (outcome.ok) throw releaseError;
    const message =
      releaseError instanceof Error
        ? releaseError.message
        : typeof releaseError === "string"
          ? releaseError
          : "unknown error";
    log(`Warning: failed to release shared device lock: ${message}`);
  }
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}
