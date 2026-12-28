import type { SyncSessionRuntime } from "./sync-session-runtime.ts";

/** Long enough for the changes of one action to share the work, and short for a person. */
const REMOVAL_DELAY_MS = 100;

function removeNow(runtime: SyncSessionRuntime): void {
  runtime.removalTimer = null;
  const { storage } = runtime;
  // Only the leader writes the replica. Whatever is left is removed when the next session reads it.
  if (!runtime.leader || !storage?.removeSuperseded) return;
  void runtime.enqueueStorageWrite(async () => storage.removeSuperseded?.());
}

/** Takes replaced rows out of the stored snapshot once the changes that arrive now are stored. */
export function scheduleRemoval(runtime: SyncSessionRuntime): void {
  if (!runtime.storage?.removeSuperseded || runtime.removalTimer !== null || runtime.revoked)
    return;
  if (runtime.closed) removeNow(runtime);
  else runtime.removalTimer = setTimeout(() => removeNow(runtime), REMOVAL_DELAY_MS);
}

/** A session that closes does not leave the work for later. */
export function finishRemoval(runtime: SyncSessionRuntime): void {
  if (runtime.removalTimer === null) return;
  clearTimeout(runtime.removalTimer);
  removeNow(runtime);
}
