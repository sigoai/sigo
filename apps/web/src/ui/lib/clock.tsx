import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { createContext, use, type ReactNode } from "react";

/** Clock wake-up granularity: relative labels need minute boundaries; sub-minute countdowns need seconds. */
export type ClockPrecision = "minute" | "second";

const PERIOD_MS = { minute: 60_000, second: 1_000 } satisfies Record<ClockPrecision, number>;

/**
 * Shared relative-time clock (ADR-0049 section 7): one `setTimeout` aligned to the next minute
 * boundary while only minute-granular labels are mounted, switching to one-second ticks only while
 * a second-precision subscriber is mounted.
 */
export function createClockStore() {
  const store = createStore(() => ({ now: Date.now() }));
  const subscribe = store.subscribe;
  let listeners = 0;
  let secondListeners = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(timer);
    timer = undefined;
  }
  function schedule() {
    stop();
    if (listeners === 0) return;
    const period = PERIOD_MS[secondListeners > 0 ? "second" : "minute"];
    timer = setTimeout(tick, period - (Date.now() % period));
  }
  function tick() {
    store.setState({ now: Date.now() });
    schedule();
  }
  function attach(listener: Parameters<typeof subscribe>[0], precision: ClockPrecision) {
    const unsubscribe = subscribe(listener);
    listeners += 1;
    if (precision === "second") secondListeners += 1;
    if (listeners === 1) tick();
    else if (precision === "second" && secondListeners === 1) schedule();
    let attached = true;
    return () => {
      if (!attached) return;
      attached = false;
      unsubscribe();
      listeners -= 1;
      if (precision === "second") secondListeners -= 1;
      if (listeners === 0) stop();
      else if (precision === "second" && secondListeners === 0) schedule();
    };
  }
  /** Store view whose subscribers keep the clock in one-second ticks while mounted. */
  const seconds = {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: (listener: Parameters<typeof subscribe>[0]) => attach(listener, "second"),
  };
  return Object.assign(store, {
    subscribe: (listener: Parameters<typeof subscribe>[0]) => attach(listener, "minute"),
    seconds,
    stop,
  });
}

export type ClockStore = ReturnType<typeof createClockStore>;

const defaultClockStore = createClockStore();
const ClockContext = createContext<ClockStore>(defaultClockStore);

export function ClockProvider({ store, children }: { store: ClockStore; children: ReactNode }) {
  return <ClockContext value={store}>{children}</ClockContext>;
}

const disabledClock = {
  subscribe: () => () => undefined,
  getState: () => ({ now: 0 }),
  getInitialState: () => ({ now: 0 }),
};

/**
 * Shared clock for relative time labels. Minute precision (default) wakes only at minute
 * boundaries; pass `"second"` only from sub-minute countdown controls, which keep one-second ticks
 * while mounted.
 */
export function useNow(enabled = true, precision: ClockPrecision = "minute"): number {
  const clockStore = use(ClockContext);
  const clock = precision === "second" ? clockStore.seconds : clockStore;
  return useStore(enabled ? clock : disabledClock, ({ now }) => now);
}
