import { pendingPreferenceStore } from "../storage/preferences-storage.ts";

/** Serialize read-modify-write cycles so Settings edits and reconnect backfills do not overwrite each other. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/** Record computers that have not yet received the current preference (overwrites prior entries under the same service). */
export function markPreferencePending(
  service: URL,
  environmentIds: readonly string[],
): Promise<void> {
  return serial(async () => {
    const pending = pendingPreferenceStore.getState();
    pendingPreferenceStore.setState({ ...pending, [service.origin]: [...new Set(environmentIds)] });
  });
}

/**
 * Backfill registration for connected computers that have not yet received the current preference.
 * When `sync` returns false (system notifications not permitted), keep the records to retry on reconnect after permission is granted.
 * Computers whose registration fails are also retained, and errors are rethrown to the caller.
 */
export function flushPreferencePending(
  service: URL,
  connected: readonly string[],
  signal: AbortSignal,
  sync: (environmentIds: readonly string[], signal: AbortSignal) => Promise<boolean>,
): Promise<void> {
  return serial(async () => {
    const pending = pendingPreferenceStore.getState();
    const waiting = pending[service.origin] ?? [];
    const due = waiting.filter((id) => connected.includes(id));
    if (due.length === 0 || signal.aborted) return;
    const synced = new Set<string>();
    try {
      for (const id of due) {
        if (!(await sync([id], signal))) return;
        synced.add(id);
      }
    } finally {
      // Read-modify-write runs inside serial so no new marks occur concurrently: remove only computers synced in this pass.
      if (synced.size > 0)
        pendingPreferenceStore.setState({
          ...pending,
          [service.origin]: waiting.filter((id) => !synced.has(id)),
        });
    }
  });
}
