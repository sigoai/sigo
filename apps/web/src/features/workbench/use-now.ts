import { useState, useSyncExternalStore } from "react";

const TICK_MS = 30_000;

const listeners = new Set<() => void>();
let currentNow = Date.now();
let intervalId: ReturnType<typeof setInterval> | undefined;
let pinnedInTask = false;

function tick(): void {
  currentNow = Date.now();
  for (const listener of listeners) listener();
}

function subscribeNow(listener: () => void): () => void {
  if (listeners.size === 0) {
    currentNow = Date.now();
    intervalId = setInterval(tick, TICK_MS);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && intervalId !== undefined) {
      clearInterval(intervalId);
      intervalId = undefined;
    }
  };
}

function readNow(): number {
  if (intervalId === undefined && !pinnedInTask) {
    currentNow = Date.now();
    pinnedInTask = true;
    queueMicrotask(() => {
      pinnedInTask = false;
    });
  }
  return currentNow;
}

function subscribeDisabled(): () => void {
  return () => undefined;
}

function readDisabled(): number {
  return 0;
}

/**
 * Current timestamp ticking every 30 seconds via a single shared interval while at least one active subscriber exists.
 * Pass `enabled = false` to skip subscribing (0 timers registered when targets are online).
 */
export function useNow(enabled = true): number {
  const [mountedAt] = useState(() => (enabled ? Date.now() : 0));
  const shared = useSyncExternalStore(
    enabled ? subscribeNow : subscribeDisabled,
    enabled ? readNow : readDisabled,
    readDisabled,
  );
  if (!enabled) return 0;
  if (mountedAt > shared && mountedAt - shared < TICK_MS) return mountedAt;
  return shared;
}
