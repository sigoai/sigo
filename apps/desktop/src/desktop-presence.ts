import type { CorePowerEventKind } from "@sigo/environment/contract";
import { HANDOFF_IDLE_MS, type HandoffPresence } from "@sigo/terminals/contract";
import { powerMonitor } from "electron";

import { trackPresence } from "./presence.ts";

/** How often to poll the system idle state. */
const IDLE_POLL_MS = 15_000;

/**
 * Connects powerMonitor lock-screen, suspend, resume events and periodic idle polling to
 * {@link trackPresence}: idle longer than HANDOFF_IDLE_MS counts as away; also forwards system
 * suspend/resume via `onPower` so Host daemon can re-verify the local core session.
 * Reports the initial state on startup, then only fires on away-state transitions. Returns a cleanup function.
 */
export function watchPresence(
  onChange: (presence: HandoffPresence) => void,
  onPower?: (event: CorePowerEventKind, at: number) => void,
): () => void {
  const idleSeconds = HANDOFF_IDLE_MS / 1000;
  const presence = trackPresence(
    onChange,
    () => powerMonitor.getSystemIdleState(idleSeconds),
    onPower,
  );
  const poll = setInterval(() => presence.poll(), IDLE_POLL_MS);
  const { lockScreen, unlockScreen, suspend, resume } = presence;
  powerMonitor.on("lock-screen", lockScreen);
  powerMonitor.on("suspend", suspend);
  powerMonitor.on("resume", resume);
  powerMonitor.on("unlock-screen", unlockScreen);
  return () => {
    clearInterval(poll);
    powerMonitor.off("lock-screen", lockScreen);
    powerMonitor.off("suspend", suspend);
    powerMonitor.off("resume", resume);
    powerMonitor.off("unlock-screen", unlockScreen);
  };
}
