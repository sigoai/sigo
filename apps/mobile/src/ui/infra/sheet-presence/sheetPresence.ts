import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { createContext, use } from "react";

export interface SheetPresence {
  readonly active: boolean;
  readonly covering: boolean;
  readonly parentId: string | null;
  readonly release?: () => void;
}

interface PresenceState {
  readonly entries: ReadonlyMap<string, SheetPresence>;
}

export interface PresentationSlot {
  readonly ready: Promise<void>;
  readonly abort: () => void;
}

function anyActive({ entries }: PresenceState): boolean {
  for (const entry of entries.values()) if (entry.active) return true;
  return false;
}

function anyCovering({ entries }: PresenceState): boolean {
  for (const entry of entries.values()) if (entry.covering) return true;
  return false;
}

function blockersOf(id: string, parentId: string | null, entries: PresenceState["entries"]) {
  const ancestors = new Set([id]);
  let cursor = parentId;
  while (cursor !== null && !ancestors.has(cursor)) {
    ancestors.add(cursor);
    cursor = entries.get(cursor)?.parentId ?? null;
  }
  return [...entries].filter(([otherId, entry]) => entry.active && !ancestors.has(otherId));
}

export function createSheetPresence() {
  const store = createStore<PresenceState>(() => ({ entries: new Map() }));
  const pendingSlots = new Set<() => void>();
  let reserved: string | undefined;

  function report(id: string, presence: SheetPresence | undefined): void {
    const previous = store.getState().entries;
    if (previous.get(id) === presence) return;
    const entries = new Map(previous);
    if (presence?.active || presence?.covering) entries.set(id, presence);
    else if (!entries.delete(id)) return;
    if (reserved === id) reserved = undefined;
    store.setState({ entries });
  }

  function dismissAllSheets(): void {
    [...pendingSlots].forEach((revoke) => revoke());
    for (const entry of store.getState().entries.values()) {
      if (entry.active) entry.release?.();
    }
  }

  function acquire(id: string, parentId: string | null, onRevoked: () => void): PresentationSlot {
    let aborted = false;
    let unsubscribe: (() => void) | undefined;
    const released = new Set<string>();
    const revoke = () => onRevoked();
    pendingSlots.add(revoke);
    function clearSubscription() {
      unsubscribe?.();
      unsubscribe = undefined;
    }

    function abort() {
      if (aborted) return;
      aborted = true;
      pendingSlots.delete(revoke);
      clearSubscription();
      if (reserved === id) {
        reserved = undefined;
        store.setState(({ entries }) => ({ entries }));
      }
    }

    const ready = new Promise<void>((resolve) => {
      const check = ({ entries }: PresenceState) => {
        if (aborted || reserved !== undefined) return;
        const blockers = blockersOf(id, parentId, entries);
        if (blockers.length === 0) {
          reserved = id;
          clearSubscription();
          resolve();
          return;
        }
        for (const [blockerId, entry] of blockers) {
          if (released.has(blockerId)) continue;
          released.add(blockerId);
          entry.release?.();
        }
      };
      unsubscribe = store.subscribe(check);
      check(store.getState());
    });

    return {
      ready,
      abort,
    };
  }

  return {
    store,
    report,
    dismissAllSheets,
    acquire,
    subscribeIdle(listener: () => void) {
      return store.subscribe((next, previous) => {
        if (!anyActive(next) && anyActive(previous)) listener();
      });
    },
  };
}

export type SheetPresenceScope = ReturnType<typeof createSheetPresence>;
export const SheetPresenceContext = createContext<SheetPresenceScope | undefined>(undefined);

export function useSheetPresence() {
  const scope = use(SheetPresenceContext);
  if (!scope) throw new Error("Sheet presence is not mounted.");
  return scope;
}

export function useIsSheetOpen(): boolean {
  return useStore(useSheetPresence().store, anyActive);
}

export function useIsSheetOccludingScreen(): boolean {
  return useStore(useSheetPresence().store, anyCovering);
}
