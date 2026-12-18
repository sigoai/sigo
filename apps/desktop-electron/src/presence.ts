import type { CorePowerEventKind } from "@sigo/environment/contract";
import type { HandoffPresence } from "@sigo/terminals/contract";

/** System idle state (matching Electron's `powerMonitor.getSystemIdleState` values). */
export type IdleState = "active" | "idle" | "locked" | "unknown";

/** Entry points for system events and periodic polling, wired by the Electron host to powerMonitor. */
export interface Presence {
  lockScreen: () => void;
  unlockScreen: () => void;
  suspend: () => void;
  resume: () => void;
  /** Poll the idle state once. */
  poll: () => void;
}

/** Whether an idle state counts as away. */
function awayIn(state: IdleState) {
  return state === "idle" || state === "locked";
}

/**
 * Whether the computer is "away" (for handoff): lock-screen and suspend mark away immediately,
 * unlock marks back; polled idle state (already incorporating the idle threshold) marks away on
 * idle/locked and back on active. Idle state only takes effect when it changes, so it never
 * overrides explicit lock/unlock events. On resume, re-checks the current idle state: sleep without
 * a lock screen produces no unlock event, and idle state stays active. Reports the initial idle
 * state at startup (the machine may already be idle or locked), then fires only when away flips.
 * Optional `onPower` is notified on every `suspend`/`resume` so Host daemon can pause heartbeats and
 * proactively re-verify the local core on wake.
 */
export function trackPresence(
  onChange: (presence: HandoffPresence) => void,
  idleState: () => IdleState,
  onPower?: (event: CorePowerEventKind, at: number) => void,
): Presence {
  let idle = idleState();
  // Start as present when idle state is unknown: the workbench just opened, so someone is likely active.
  let away = awayIn(idle);
  onChange({ away, at: Date.now() });
  const report = (next: boolean) => {
    if (next === away) return;
    away = next;
    onChange({ away, at: Date.now() });
  };
  const apply = (state: IdleState) => {
    if (state === "active") report(false);
    else if (awayIn(state)) report(true);
  };
  return {
    lockScreen: () => report(true),
    suspend: () => {
      onPower?.("suspend", Date.now());
      report(true);
    },
    unlockScreen: () => report(false),
    resume: () => {
      onPower?.("resume", Date.now());
      idle = idleState();
      apply(idle);
    },
    poll: () => {
      const state = idleState();
      if (state === idle) return;
      idle = state;
      apply(state);
    },
  };
}
