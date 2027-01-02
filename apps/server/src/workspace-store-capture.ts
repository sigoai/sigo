import { parseCollabRoomId } from "@sigo/collab/schema";
import type { WorkspaceRoomRecord } from "@sigo/workspaces/server";
import { z } from "zod";

import type { WorkspaceGrantLog } from "./workspace-grant-log.ts";
import { captureRegistry } from "./workspace-grant-repair.ts";
import { readGrants } from "./workspace-grant-state.ts";
import { captureRoute, type RecoveryBindings } from "./workspace-recovery.ts";

const identifier = z.string().regex(/^[a-z][a-z0-9_]*$/);
const table = z.object({ name: identifier, rows: z.int().nonnegative() });
export type CaptureRequest = { pointId: string; deadline: number };

/** How long a periodic point may hold back writes. */
export const CAPTURE_LIMIT_MS = 1_000;

// Only a periodic point has a timeout. Never clear an incident fence or an admission.
// A failed cut is discarded and the scheduler starts a new operation with a fresh id.
export async function boundedCapture<T>(
  run: (deadline: number) => Promise<T>,
  deadline: number = Date.now() + CAPTURE_LIMIT_MS,
  onError?: (error: unknown) => void,
): Promise<T | null> {
  if (Date.now() >= deadline) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deadline - Date.now());
  });
  try {
    const result = await Promise.race([timeout, run(deadline)]);
    return Date.now() < deadline ? result : null;
  } catch (error) {
    onError?.(error);
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// A page of a recovery point holds as many rows as fit in this much text, and always at least one. A row
// has at most 8 MB in a Durable Object, so a page also stays below the 32 MiB of a call between Workers.
const SLICE_TEXT_LIMIT = 1_024 * 1_024;
const READ_ROWS = 8;

/** The rows of the page that starts at the first row given. */
export function takeSlice<Row extends Record<string, SqlStorageValue>>(
  rows: Iterable<Row>,
): [Row, ...Row[]] | [] {
  const slice: Row[] = [];
  let size = 0;
  for (const row of rows) {
    // Numbers and short values count as well, so that a page of small rows stays bounded.
    for (const value of Object.values(row))
      size +=
        8 +
        (typeof value === "string"
          ? value.length
          : value instanceof ArrayBuffer
            ? value.byteLength
            : 0);
    if (slice.length > 0 && size > SLICE_TEXT_LIMIT) break;
    slice.push(row);
  }
  const [first, ...rest] = slice;
  return first ? [first, ...rest] : [];
}

function dropPinnedTables(sql: SqlStorage, prefix: string) {
  const old = sql
    .exec("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB ?", prefix + "row_*")
    .toArray();
  for (const row of old) sql.exec("DROP TABLE " + identifier.parse(row.name));
}

/** Frees the rows of the previous point. Doing it before the write barrier keeps the barrier short. */
export function releaseStore(storage: DurableObjectStorage) {
  storage.transactionSync(() => {
    dropPinnedTables(storage.sql, "ws_capture_");
    storage.sql.exec("DELETE FROM ws_capture_index");
  });
}

// Pin SQL rows locally without moving the body through the Worker or relying on ws_changes.
// One slot per object. A newer point invalidates every outstanding page token atomically.
function pinTables(storage: DurableObjectStorage, request: CaptureRequest, scope: "ws" | "collab") {
  const { sql } = storage;
  const prefix = scope + "_capture_";
  const index = prefix + "index";
  return storage.transactionSync(() => {
    if (Date.now() >= request.deadline) throw new Error("Capture expired");
    dropPinnedTables(sql, prefix);
    sql.exec("DELETE FROM " + index);
    const source = sql
      .exec(
        `SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_*' AND name NOT GLOB 'sqlite_*'
     AND name NOT GLOB 'document_search*' AND name NOT GLOB ? ORDER BY name`,
        prefix + "*",
      )
      .toArray();
    const tables = source.map((row) => {
      const name = identifier.parse(row.name);
      // Empty collections still belong in the manifest. Avoid schema changes for them.
      const entry = table.parse({
        name,
        rows: sql.exec("SELECT count(*) AS n FROM " + name).one().n,
      });
      if (entry.rows)
        sql.exec("CREATE TABLE " + prefix + "row_" + name + " AS SELECT * FROM " + name);
      sql.exec("INSERT INTO " + index + " VALUES(?,?,?)", request.pointId, name, entry.rows);
      return entry;
    });
    if (Date.now() >= request.deadline) throw new Error("Capture expired");
    return tables;
  });
}

export function readSlice(
  storage: DurableObjectStorage,
  scope: "ws" | "collab",
  pointId: string,
  name: string,
  offset: number,
) {
  const prefix = scope + "_capture_";
  const sql = storage.sql;
  const entry = sql
    .exec(
      "SELECT rows FROM " + prefix + "index WHERE point_id=? AND name=?",
      z.uuid().parse(pointId),
      identifier.parse(name),
    )
    .toArray()[0];
  if (!entry) throw new Error("Recovery slice unavailable");
  const start = z.int().nonnegative().parse(offset);
  if (entry.rows === 0 && start === 0) return [];
  // Read a few rows at a time to the end: a cursor that is left open locks the table.
  function* pinned() {
    for (let after = start; after < Number(entry?.rows); after += READ_ROWS)
      yield* sql
        .exec(
          "SELECT * FROM " + prefix + "row_" + name + " WHERE rowid>? ORDER BY rowid LIMIT ?",
          after,
          READ_ROWS,
        )
        .toArray();
  }
  const page = takeSlice(pinned());
  if (page.length === 0 || page.length > Number(entry.rows) - start)
    throw new Error("Incomplete recovery slice");
  return page;
}

export function pinStore(
  storage: DurableObjectStorage,
  request: CaptureRequest,
  registry: readonly WorkspaceRoomRecord[],
) {
  const sql = storage.sql;
  const entities = sql
    .exec(`SELECT 'task-description:'||id roomId FROM tasks
 UNION ALL SELECT 'document-body:'||id FROM documents ORDER BY roomId`)
    .toArray()
    .map((row) => z.string().parse(row.roomId));
  const known = new Map(registry.map((room) => [room.roomId, room]));
  const rooms = entities.map((roomId) => {
    const entry = known.get(roomId);
    if (!entry) return { roomId, state: "uninitialized" as const };
    const parsed = parseCollabRoomId(roomId);
    if (!parsed || entry.entityId !== parsed.entityId || entry.entityType !== parsed.entityType)
      throw new Error("Room identity mismatch");
    known.delete(roomId);
    return {
      roomId,
      state: entry.isOpen ? ("open" as const) : ("closed" as const),
      generation: entry.generation,
    };
  });
  if (known.size) throw new Error("Orphaned Workspace room");
  return { tables: pinTables(storage, request, "ws"), rooms };
}

// TaskEditStorage clears a completed edit by writing an empty value. Only a nonempty
// preparation or an unfinished conversion makes the room unsafe to capture or restore.
export function hasPendingRoomEdit(sql: SqlStorage) {
  return (
    sql
      .exec(
        "SELECT 1 FROM collab_meta WHERE key='prepared_task_edit' AND value<>'' UNION ALL SELECT 1 FROM collab_description_conversions WHERE phase='prepared' LIMIT 1",
      )
      .toArray().length > 0
  );
}

export function pinRoom(storage: DurableObjectStorage, request: CaptureRequest) {
  const sql = storage.sql;
  if (!sql.exec("SELECT 1 FROM sqlite_master WHERE name='collab_meta'").toArray().length)
    return null;
  const meta = new Map(
    sql
      .exec(
        "SELECT key,value FROM collab_meta WHERE key IN ('seeded','generation','schema_version')",
      )
      .toArray()
      .map((row) => [row.key, row.value]),
  );
  if (hasPendingRoomEdit(sql)) throw new Error("Pending room edit");
  const generation = z.coerce
    .number()
    .int()
    .positive()
    .parse(meta.get("generation") ?? 1);
  const schemaVersion = z.coerce
    .number()
    .int()
    .positive()
    .parse(meta.get("schema_version") ?? 1);
  const snap = sql.exec("SELECT compacted_seq FROM collab_snapshot WHERE id=1").toArray()[0];
  const snapshotSeq = z
    .int()
    .nonnegative()
    .parse(snap?.compacted_seq ?? 0);
  const tail = sql
    .exec("SELECT count(*) n,min(seq) first,max(seq) last FROM collab_update_log")
    .one();
  const issued =
    sql.exec("SELECT seq FROM sqlite_sequence WHERE name='collab_update_log'").toArray()[0]?.seq ??
    0;
  const tailSeq = z
    .int()
    .nonnegative()
    .parse(tail.last ?? snapshotSeq);
  if (
    issued !== tailSeq ||
    (tail.n && tail.first !== snapshotSeq + 1) ||
    tailSeq - snapshotSeq !== tail.n ||
    (!snap && !tail.n && (meta.has("seeded") || generation > 1))
  )
    throw new Error("Missing room state");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS collab_capture_index(point_id TEXT NOT NULL,name TEXT PRIMARY KEY,rows INTEGER NOT NULL)",
  );
  return {
    generation,
    schemaVersion,
    snapshotSeq,
    tailSeq,
    tables: pinTables(storage, request, "collab"),
  };
}

export class MissingSourceRoom extends Error {}

export async function pinRooms(
  env: RecoveryBindings,
  bindingId: string,
  request: CaptureRequest,
  inventory: ReturnType<typeof pinStore>["rooms"],
  routed: Set<string>,
) {
  return Promise.all(
    inventory.map(async (room) => {
      if (room.state === "uninitialized" && !routed.has(room.roomId)) return room;
      const pinned = await env.COLLAB_ROOM.getByName(
        bindingId + "/" + room.roomId,
      ).pinRecoverySlice(request);
      if (room.state === "uninitialized" && !pinned) return room;
      if (!pinned) throw new MissingSourceRoom();
      if (room.generation !== pinned.generation)
        throw new Error("Incomplete Workspace room registry");
      return { ...room, ...pinned };
    }),
  );
}

export async function captureUnderBarrier(
  storage: DurableObjectStorage,
  env: RecoveryBindings,
  log: WorkspaceGrantLog,
  id: string,
  deadline: number,
  fence?: { phase: "frozen" | "smoke"; operationId: string },
  stage?: (step: string) => void,
) {
  stage?.("checking the Workspace route");
  const route = await captureRoute(storage, env, id, fence);
  if (!route) return null;
  stage?.("checking the grant journal");
  const last = await log.latest(id);
  if (last?.event !== "commit") return null;
  stage?.("matching the current grants to the journal");
  const grants = await readGrants(env.DB, id);
  if (!grants || JSON.stringify(grants) !== last.state) return null;
  stage?.("reading the Workspace registry");
  const registry = await captureRegistry(env.DB, id);
  const pointId = crypto.randomUUID();
  const capturedAt = Date.now();
  stage?.("pinning the Workspace store");
  const store = await env.WORKSPACE_STORE.getByName(route.bindingId).pinRecoverySlice(
    { pointId, deadline },
    id,
    grants.rosterVersion - Number(route.phase === "frozen"),
  );
  const routed = new Set(
    storage.sql
      .exec<{ room: string }>("SELECT room FROM routed_rooms WHERE binding=?", route.bindingId)
      .toArray()
      .map((row) => row.room),
  );
  if (Date.now() >= deadline) return null;
  stage?.("pinning the collaboration rooms");
  const rooms = await pinRooms(env, route.bindingId, { pointId, deadline }, store.rooms, routed);
  stage?.("rechecking the grants and route");
  if (
    JSON.stringify(await readGrants(env.DB, id)) !== last.state ||
    JSON.stringify(await captureRoute(storage, env, id, fence)) !== JSON.stringify(route) ||
    Date.now() >= deadline
  )
    return null;
  return {
    ...route,
    format: 1 as const,
    tables: store.tables,
    rooms,
    pointId,
    capturedAt,
    grantHash: last.hash,
    rosterVersion: grants.rosterVersion,
    version: grants.version,
    grants,
    registry,
  };
}
