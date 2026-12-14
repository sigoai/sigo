import type { RuntimeSupervisorState } from "./runtime-supervisor-state.ts";
import { runtimeDrainReplySchema, type RuntimeDrainResult } from "./runtime-worker-contract.ts";
import { requestWorkerJson } from "./worker-transport.ts";

/** Default bounded drain window before a planned Host daemon upgrade restart (ADR-0067). */
export const DEFAULT_UPGRADE_DRAIN_MS = 5_000;

const IDLE_DRAIN_RESULT: RuntimeDrainResult = {
  drained: true,
  timedOut: false,
  interruptedTurns: 0,
  uncertainActionCount: 0,
};

/**
 * Give an active Runtime worker a bounded drain window before stopping it during a planned upgrade.
 * When Runtime is idle/stopped, returns immediately with zero delay.
 */
export async function drainRuntimeWorker(
  state: RuntimeSupervisorState,
  timeoutMs: number = DEFAULT_UPGRADE_DRAIN_MS,
): Promise<RuntimeDrainResult> {
  const current = state.active;
  if (!current || current.process.signal.aborted) {
    return IDLE_DRAIN_RESULT;
  }
  const budgetMs = Math.max(0, Math.floor(timeoutMs));
  state.timers.cancelIdle();
  state.expectedExits.add(current);
  let result: RuntimeDrainResult = {
    drained: false,
    timedOut: true,
    interruptedTurns: 0,
    uncertainActionCount: 0,
  };
  try {
    const reply = await requestWorkerJson(
      current.process.path,
      "/drain",
      { timeoutMs: budgetMs },
      AbortSignal.timeout(budgetMs + 2_000),
    );
    result = runtimeDrainReplySchema.parse(reply);
    if (result.timedOut) {
      state.log(
        `Runtime upgrade drain hit ${budgetMs} ms deadline (interrupted ${result.interruptedTurns} turn(s), ${result.uncertainActionCount} uncertain external action(s)).`,
      );
    } else {
      state.log("Runtime upgrade drain completed cleanly.");
    }
  } catch (error: unknown) {
    state.log(
      `Runtime upgrade drain did not reply before stop: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    if (state.active === current) {
      state.active = undefined;
      state.runtimeState = undefined;
    }
    await current.process.stop();
  }
  return result;
}
