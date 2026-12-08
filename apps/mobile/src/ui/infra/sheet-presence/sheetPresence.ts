// Global presence and occlusion surface for sheets -- summarizes only whether any sheet is open,
// whether it actually covers the screen, and when all sheets close; holds no feature state.
// Uses a custom external store instead of zustand to avoid adding a dependency for this single signal.
import { useSyncExternalStore } from "react";

export interface SheetPresence {
  /** Presentation has been sent to native and dismiss has not finished yet (presenting / open / dismissing). */
  readonly active: boolean;
  /** Sheet top edge covers the underlying screen in its actual position (false for half-height sheets). */
  readonly covering: boolean;
  /** Publisher id of the parent sheet in a stacked hierarchy; null at the root. */
  readonly parentId: string | null;
  /** Yield presentation slot: ask this publisher to dismiss when an unrelated sheet presents (resolves as cancelled). */
  readonly release?: () => void;
}

interface PresenceState {
  readonly entries: Readonly<Record<string, SheetPresence>>;
}

type Listener = () => void;
type TransitionListener = (state: PresenceState, previous: PresenceState) => void;

let state: PresenceState = { entries: {} };
const listeners = new Set<Listener>();
const transitionListeners = new Set<TransitionListener>();

function publish(next: PresenceState): void {
  const previous = state;
  state = next;
  listeners.forEach((listener) => listener());
  transitionListeners.forEach((listener) => listener(state, previous));
}

export function publishSheetPresence(id: string, presence: SheetPresence): void {
  publish({ entries: { ...state.entries, [id]: presence } });
}

export function withdrawSheetPresence(id: string): void {
  if (!(id in state.entries)) return;
  const rest = Object.fromEntries(Object.entries(state.entries).filter(([key]) => key !== id));
  publish({ entries: rest });
}

/** Report from publisher: withdraw entry if neither active nor covering, otherwise publish. */
export function reportSheetPresence(id: string, presence: SheetPresence): void {
  if (!presence.active && !presence.covering) withdrawSheetPresence(id);
  else publishSheetPresence(id, presence);
}

function anyActive(entries: PresenceState["entries"]): boolean {
  return Object.values(entries).some((entry) => entry.active);
}

function anyCovering(entries: PresenceState["entries"]): boolean {
  return Object.values(entries).some((entry) => entry.covering);
}

const subscribe = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const getSnapshot = (): PresenceState => state;

/** Imperatively read whether any sheet is currently open. */
export function isSheetOpen(): boolean {
  return anyActive(state.entries);
}

export function useIsSheetOpen(): boolean {
  return anyActive(useSyncExternalStore(subscribe, getSnapshot, getSnapshot).entries);
}

/** Whether the underlying screen is fully covered by a sheet (distinct from simply being open). */
export function useIsSheetOccludingScreen(): boolean {
  return anyCovering(useSyncExternalStore(subscribe, getSnapshot, getSnapshot).entries);
}

/** Subscribe to "all sheets closed": fires when the active set transitions from non-empty to empty. Returns unsubscribe. */
export function subscribeSheetIdle(listener: () => void): () => void {
  const transition: TransitionListener = (next, previous) => {
    if (!anyActive(next.entries) && anyActive(previous.entries)) listener();
  };
  transitionListeners.add(transition);
  return () => transitionListeners.delete(transition);
}

const TEST_OCCLUDER_ID = "test-occluder";

/** Test-only direct write of occlusion state; in production occlusion is driven by actual sheet position. */
export function setSheetOccludingScreen(occluding: boolean): void {
  if (occluding) {
    publishSheetPresence(TEST_OCCLUDER_ID, { active: false, covering: true, parentId: null });
  } else {
    withdrawSheetPresence(TEST_OCCLUDER_ID);
  }
}

function ancestorsOf(id: string, parentId: string | null, entries: PresenceState["entries"]) {
  const ancestors = new Set<string>();
  let cursor = parentId;
  while (cursor !== null && !ancestors.has(cursor) && cursor !== id) {
    ancestors.add(cursor);
    cursor = entries[cursor]?.parentId ?? null;
  }
  return ancestors;
}

function blockersOf(id: string, parentId: string | null, entries: PresenceState["entries"]) {
  const ancestors = ancestorsOf(id, parentId, entries);
  return Object.entries(entries).filter(
    ([otherId, entry]) => entry.active && otherId !== id && !ancestors.has(otherId),
  );
}

/** Revokers for requests still waiting on a presentation slot (used by `dismissAllSheets`). */
const pendingSlotRevokers = new Set<() => void>();

/** Dismiss the entire stack: ask all active sheets to close (cancelled) and immediately revoke pending slot requests. */
export function dismissAllSheets(): void {
  [...pendingSlotRevokers].forEach((revoke) => revoke());
  for (const entry of Object.values(state.entries)) {
    if (entry.active) entry.release?.();
  }
}

export interface PresentationSlot {
  /** Resolves once all unrelated sheets finish native dismissal; never resolves after `abort`. */
  readonly ready: Promise<void>;
  readonly abort: () => void;
}

/**
 * Acquire a presentation slot: keep sheets on the parent stack chain,
 * ask all other active sheets to yield, and wait for their native didDismiss events.
 */
export function acquirePresentationSlot(
  id: string,
  parentId: string | null,
  onRevoked: () => void = () => undefined,
): PresentationSlot {
  let aborted = false;
  let unsubscribe: (() => void) | null = null;
  const released = new Set<string>();
  const revoke = () => onRevoked();
  pendingSlotRevokers.add(revoke);

  const ready = new Promise<void>((resolve) => {
    const check = (entries: PresenceState["entries"]): boolean => {
      if (aborted) return true;
      const blockers = blockersOf(id, parentId, entries);
      if (blockers.length === 0) {
        pendingSlotRevokers.delete(revoke);
        resolve();
        return true;
      }
      for (const [blockerId, entry] of blockers) {
        if (released.has(blockerId)) continue;
        released.add(blockerId);
        entry.release?.();
      }
      return false;
    };
    if (check(state.entries)) return;
    const transition: TransitionListener = (next) => {
      if (check(next.entries)) {
        transitionListeners.delete(transition);
        unsubscribe = null;
      }
    };
    transitionListeners.add(transition);
    unsubscribe = () => transitionListeners.delete(transition);
  });

  return {
    ready,
    abort: () => {
      aborted = true;
      pendingSlotRevokers.delete(revoke);
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
