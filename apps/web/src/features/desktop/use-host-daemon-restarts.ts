import { useEffect, useState } from "react";

import { useDesktopBridge } from "./use-desktop-bridge.ts";

/**
 * Desktop: tracks local Host daemon liveness and how many times it has recovered from a stop/restart (ADR-0014 / SIGO-262).
 * - `serving` is false when Desktop's connection to Host daemon drops; native TerminalHost panes continue working.
 * - `restarts` increments on `false -> true` transitions to tell the workbench to resync the Host daemon control stream.
 * Outside Desktop, this always returns `{ serving: true, restarts: 0 }`.
 */
export function useHostDaemonPresence(): { serving: boolean; restarts: number } {
  const desktop = useDesktopBridge();
  const [state, setState] = useState({ serving: true, restarts: 0 });
  useEffect(() => {
    if (!desktop) return;
    let wasServing: boolean | undefined;
    return desktop.onHostDaemonChange((serving) => {
      const now = serving === true;
      const restarted = wasServing === false && now;
      wasServing = now;
      setState((current) => ({
        serving: now,
        restarts: restarted ? current.restarts + 1 : current.restarts,
      }));
    });
  }, [desktop]);
  return state;
}

export function useHostDaemonRestarts(): number {
  return useHostDaemonPresence().restarts;
}
