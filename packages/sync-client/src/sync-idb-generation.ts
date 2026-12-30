import type { IDBPDatabase } from "idb";
import { z } from "zod";

import type { createDeferredStorage } from "./sync-idb-deferred.ts";
import { META_STATE_KEY, META_STORE, ROWS_STORE } from "./sync-idb-schema.ts";
import { writeReplica } from "./sync-idb-writer.ts";
export const GENERATION_KEY = "recoveryGeneration";
const generationSchema = z.object({ generation: z.int().positive() });
export function generationOf(raw: unknown): number {
  return raw === undefined ? 1 : generationSchema.parse(raw).generation;
}

export async function advanceReplicaGeneration(
  db: IDBPDatabase,
  next: number,
  clearSnapshot: ReturnType<typeof createDeferredStorage>["clear"],
): Promise<void> {
  generationSchema.parse({ generation: next });
  await writeReplica(db, async (tx) => {
    const meta = tx.objectStore(META_STORE);
    const current = generationOf(await meta.get(GENERATION_KEY));
    if (next < current) throw new Error("Stale Workspace generation.");
    if (next === current) return;
    // The committed marker with no cursor survives a crash before the next snapshot.
    await Promise.all([
      tx.objectStore(ROWS_STORE).clear(),
      clearSnapshot(meta),
      meta.delete(META_STATE_KEY),
    ]);
    await meta.put({ key: GENERATION_KEY, generation: next });
  });
}
