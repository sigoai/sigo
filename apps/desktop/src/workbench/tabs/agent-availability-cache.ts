import { type Accessor, cleanup, effect, signal } from "nsh";
import type { AgentAvailabilityVm } from "sigo-native";

/**
 * Which agents the computer of `core` has. The last answer stays while it asks again; it is null
 * until the first one, and again after the core changes.
 */
export function createAgentAvailabilityCache(
  core: Accessor<string | null>,
  getAvailability: () => Promise<AgentAvailabilityVm>,
): { readonly snapshot: Accessor<AgentAvailabilityVm | null>; readonly refresh: () => void } {
  const snapshot = signal<AgentAvailabilityVm | null>(null);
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
          if (current) snapshot.set(availability);
        })
        .catch(() => {
          // Keep the previous answer. The next opening of the menu asks again.
        })
        .finally(() => {
          pending = false;
        });
    };
    cleanup(() => {
      current = false;
      snapshot.set(null);
      refresh = undefined;
    });
    refresh();
  });

  return { snapshot, refresh: () => refresh?.() };
}
