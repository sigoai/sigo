// SQLite generation compaction and room-stats transaction helpers for CollabRoomStorage (server.ts).
import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import * as Y from "yjs";
import { z } from "zod";

import { COLLAB_SCHEMA_VERSION } from "./block-ids.ts";
import {
  COLLAB_COMPACTION_THRESHOLD_BYTES,
  COLLAB_INITIAL_GENERATION,
  type CollabRoomStats,
} from "./generation-contract.ts";
import { COLLAB_MAX_STATE_BYTES } from "./schema.ts";
import {
  parseMaxSeqRow,
  parseOptionalInt,
  parseSnapshotRow,
  readMeta,
  writeMeta,
} from "./server-schema.ts";

const endpoints = z.object({ start: z.string(), end: z.string() });
export class CommentRebindStorage {
  private readonly store: SqliteStore;

  constructor(store: SqliteStore) {
    this.store = store;
  }

  /** Keep only the new endpoints until WorkspaceStore sees the new generation.
   * Per-thread rows keep long discussions below the SQLite row size limit. */
  replace(entries: readonly { id: string; anchor: { start: string; end: string } }[]): void {
    this.store.transaction((tx) => {
      tx.run("DELETE FROM collab_meta WHERE key GLOB 'comment_rebind:*'");
      for (const {
        id,
        anchor: { start, end },
      } of entries)
        writeMeta(tx, `comment_rebind:${id}`, JSON.stringify({ start, end }));
    });
  }

  read(): ReadonlyMap<string, { start: string; end: string }> {
    const result = new Map<string, { start: string; end: string }>();
    for (const row of this.store.all(
      "SELECT key,value FROM collab_meta WHERE key GLOB 'comment_rebind:*'",
    )) {
      const id = z.string().parse(row["key"]).slice("comment_rebind:".length);
      result.set(id, endpoints.parse(JSON.parse(z.string().parse(row["value"]))));
    }
    return result;
  }
}
export function readGenerationMeta(tx: SqliteExecutor): number {
  return Math.max(
    COLLAB_INITIAL_GENERATION,
    parseOptionalInt(readMeta(tx, "generation")) ?? COLLAB_INITIAL_GENERATION,
  );
}

export function commitGenerationCompactionTx(
  tx: SqliteExecutor,
  input: {
    readonly flattenedState: Uint8Array;
    readonly nextGeneration: number;
    readonly beforeBytes: number;
    readonly afterBytes: number;
    readonly now: number;
  },
): { readonly generation: number; readonly stateBytes: number } {
  const generation = Math.max(COLLAB_INITIAL_GENERATION, Math.trunc(input.nextGeneration));
  const snapRaw = tx.get("SELECT state, compacted_seq FROM collab_snapshot WHERE id = 1");
  const prevCompactedSeq = snapRaw ? parseSnapshotRow(snapRaw).compacted_seq : 0;
  const maxRaw = tx.get("SELECT MAX(seq) AS max_seq FROM collab_update_log");
  const logMaxSeq = (maxRaw ? parseMaxSeqRow(maxRaw).max_seq : null) ?? 0;
  const compactedSeq = Math.max(prevCompactedSeq, logMaxSeq);

  tx.run(
    `INSERT INTO collab_snapshot (id, state, compacted_seq, updated_at)
     VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       state = excluded.state,
       compacted_seq = excluded.compacted_seq,
       updated_at = excluded.updated_at`,
    input.flattenedState,
    compactedSeq,
    input.now,
  );
  tx.run("DELETE FROM collab_update_log");
  const prevCount = parseOptionalInt(readMeta(tx, "compaction_count")) ?? 0;
  writeMeta(tx, "seeded", "1");
  writeMeta(tx, "schema_version", String(COLLAB_SCHEMA_VERSION));
  writeMeta(tx, "generation", String(generation));
  writeMeta(tx, "compaction_dirty", "0");
  writeMeta(tx, "state_bytes", String(input.afterBytes));
  writeMeta(tx, "last_compacted_at", String(input.now));
  writeMeta(tx, "last_compacted_from_bytes", String(input.beforeBytes));
  writeMeta(tx, "last_compacted_to_bytes", String(input.afterBytes));
  writeMeta(tx, "compaction_count", String(prevCount + 1));
  return { generation, stateBytes: input.afterBytes };
}

export function readRoomStatsTx(
  tx: SqliteExecutor,
  doc: Y.Doc,
  options?: {
    readonly maxStateBytes?: number | undefined;
    readonly compactionThresholdBytes?: number | undefined;
    readonly openConnections?: number | undefined;
  },
): CollabRoomStats {
  const stateBytes = Y.encodeStateAsUpdate(doc).byteLength;
  return {
    generation: readGenerationMeta(tx),
    stateBytes,
    maxStateBytes: options?.maxStateBytes ?? COLLAB_MAX_STATE_BYTES,
    compactionThresholdBytes:
      options?.compactionThresholdBytes ?? COLLAB_COMPACTION_THRESHOLD_BYTES,
    compactionDirty: readMeta(tx, "compaction_dirty") === "1",
    compactionCount: parseOptionalInt(readMeta(tx, "compaction_count")) ?? 0,
    lastCompactedAt: parseOptionalInt(readMeta(tx, "last_compacted_at")),
    lastCompactedFromBytes: parseOptionalInt(readMeta(tx, "last_compacted_from_bytes")),
    lastCompactedToBytes: parseOptionalInt(readMeta(tx, "last_compacted_to_bytes")),
    lastActivityAt:
      parseOptionalInt(readMeta(tx, "last_activity_at")) ??
      parseOptionalInt(readMeta(tx, "revision_last_edit_at")),
    openConnections: options?.openConnections ?? 0,
  };
}
