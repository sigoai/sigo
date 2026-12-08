import { getItemAsync, setItemAsync } from "expo-secure-store";
import { z } from "zod";

// Computers not yet synced after changing "Done - notify only when away from computer" (SecureStore; see Storage Data Dictionary).
// Preferences are stored per computer with push registration, so offline computers miss toggle changes; track them here to backfill on reconnect.

export const PENDING_PREFERENCE_KEY = "sigo.push-preference-pending";

/** Pending computer IDs grouped by service origin. */
const pendingSchema = z.record(z.string(), z.array(z.string().min(1)));
type Pending = z.infer<typeof pendingSchema>;

async function readPending(): Promise<Pending> {
  const stored = await getItemAsync(PENDING_PREFERENCE_KEY).catch(() => null);
  if (!stored) return {};
  let json: unknown;
  try {
    json = JSON.parse(stored);
  } catch {
    // Corrupted storage entry: treat as no pending computers; will be rewritten on next toggle.
    return {};
  }
  const parsed = pendingSchema.safeParse(json);
  return parsed.success ? parsed.data : {};
}

async function writePending(pending: Pending): Promise<void> {
  await setItemAsync(PENDING_PREFERENCE_KEY, JSON.stringify(pending));
}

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
    const pending = await readPending();
    await writePending({ ...pending, [service.origin]: [...new Set(environmentIds)] });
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
    const pending = await readPending();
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
        await writePending({
          ...pending,
          [service.origin]: waiting.filter((id) => !synced.has(id)),
        });
    }
  });
}
