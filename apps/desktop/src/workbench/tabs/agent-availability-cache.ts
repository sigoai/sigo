import { type Accessor, cleanup, effect } from "nsh";
import type { AgentAvailabilityVm } from "sigo-native";

import { DEFAULT_AGENT_AVAILABILITY } from "./tab-bar-model.ts";

export function createAgentAvailabilityCache(
  core: Accessor<string | null>,
  getAvailability: () => Promise<AgentAvailabilityVm>,
) {
  let snapshot = DEFAULT_AGENT_AVAILABILITY;
  let refresh: (() => void) | undefined;

  effect(() => {
    if (!core()) return;

    let current = true;
    let pending = false;
    refresh = () => {
      if (pending) return;
      pending = true;
      void Promise.resolve()
        .then(getAvailability)
        .then((availability) => {
          if (current) snapshot = availability;
        })
        .catch(() => {
          // Keep the previous result. The next menu opening can retry discovery.
        })
        .finally(() => {
          pending = false;
        });
    };
    cleanup(() => {
      current = false;
      snapshot = DEFAULT_AGENT_AVAILABILITY;
      refresh = undefined;
    });
    refresh();
  });

  return {
    snapshot: () => snapshot,
    refresh: () => refresh?.(),
  };
}
