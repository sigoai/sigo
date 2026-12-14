// SQLite generation compaction and room-stats transaction helpers for CollabRoomStorage (server.ts).
import type { SqliteExecutor } from "@sigo/sqlite-store";
import * as Y from "yjs";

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
