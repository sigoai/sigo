// Dimension polling and stream merging for cores that do not push resize notifications.
import { readSessionTerminal } from "./methods.ts";
import { CoreRpcSession } from "./session.ts";
import type { CoreObserveEvent, Grid } from "./viewer.ts";

const GRID_POLL_MS = 1000;
const GRID_POLL_MAX_MS = 3000;

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Shared dimension-polling generator for remote/legacy cores that do not push RESIZE frames (`resize_notifications: false`). */
export async function* pollTerminalGrids(
  path: string,
  coreId: string,
  address: string,
  pollSignal: AbortSignal,
  sharedSession: CoreRpcSession | undefined,
  getLastGrid: () => Grid | undefined,
  onGrid: (grid: Grid) => void,
  onStop: () => void,
): AsyncGenerator<CoreObserveEvent> {
  let delay = GRID_POLL_MS;
  let ownedPollSession: CoreRpcSession | undefined;
  try {
    while (!pollSignal.aborted) {
      await waitFor(delay, pollSignal);
      if (pollSignal.aborted) return;
      let facts: unknown;
      const useShared =
        sharedSession !== undefined &&
        sharedSession.state === "open" &&
        sharedSession.coreId === coreId;
      try {
        let activeSession: CoreRpcSession;
        if (useShared) {
          activeSession = sharedSession;
        } else {
          if (!ownedPollSession || ownedPollSession.state !== "open") {
            ownedPollSession?.close();
            ownedPollSession = await CoreRpcSession.connect(path, {
              expectedCoreId: coreId,
              signal: pollSignal,
            });
          }
          activeSession = ownedPollSession;
        }
        facts = await readSessionTerminal(activeSession, address, pollSignal);
      } catch {
        if (pollSignal.aborted) return;
        if (!useShared) {
          ownedPollSession?.close();
          ownedPollSession = undefined;
        }
        delay = Math.min(delay * 2, GRID_POLL_MAX_MS);
        continue;
      }
      if (typeof facts !== "object" || facts === null || !("cols" in facts) || !("rows" in facts)) {
        delay = Math.min(delay * 2, GRID_POLL_MAX_MS);
        continue;
      }
      const cols = facts.cols;
      const rows = facts.rows;
      if (typeof cols !== "number" || typeof rows !== "number" || cols < 1 || rows < 1) {
        delay = Math.min(delay * 2, GRID_POLL_MAX_MS);
        continue;
      }
      const lastGrid = getLastGrid();
      if (lastGrid?.cols === cols && lastGrid.rows === rows) {
        // Back off to every 3s when unchanged to avoid unnecessary SSH round-trips to machine targets.
        delay = Math.min(delay * 2, GRID_POLL_MAX_MS);
        continue;
      }
      delay = GRID_POLL_MS;
      onGrid({ cols, rows });
      yield { kind: "resize", cols, rows };
    }
  } finally {
    ownedPollSession?.close();
    onStop();
  }
}
function tagged<Side extends "frames" | "grids">(
  side: Side,
  value: Promise<IteratorResult<CoreObserveEvent>>,
): Promise<{ side: Side; result: IteratorResult<CoreObserveEvent> }> {
  return value.then((result) => ({ side, result }));
}

/** Merge two observation event streams: yield whichever arrives first, and close the other on completion. */
export async function* mergeObserve(
  frames: AsyncGenerator<CoreObserveEvent>,
  grids: AsyncGenerator<CoreObserveEvent>,
): AsyncGenerator<CoreObserveEvent> {
  let nextFrame = frames.next();
  let nextGrid = grids.next();
  try {
    while (true) {
      const ready = await Promise.race([tagged("frames", nextFrame), tagged("grids", nextGrid)]);
      if (ready.result.done) return;
      yield ready.result.value;
      if (ready.side === "frames") nextFrame = frames.next();
      else nextGrid = grids.next();
    }
  } finally {
    await frames.return?.(undefined).catch(() => undefined);
    await grids.return?.(undefined).catch(() => undefined);
  }
}
