import { MAX_CREATE_TASK_BATCH_SIZE } from "@sigo/tasks/contract";
import { WORKSPACE_RESTORE_WINDOW_MS } from "@sigo/workspaces/contract";
import { z } from "zod";

import type { CollabRoom } from "./collab-room.ts";
import { reconcileWriters } from "./workspace-barrier.ts";
import { initialRoute, parseLedger, routeSchema, type WorkspaceRoute } from "./workspace-ledger.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

export interface RecoveryBindings {
  WORKSPACE_BACKUPS?: Fetcher;
  SIGO_WORKSPACE_ISOLATION?: string;
  DB: D1Database;
  WORKSPACE_STORE: DurableObjectNamespace<WorkspaceStore>;
  COLLAB_ROOM: DurableObjectNamespace<CollabRoom>;
}

export type { WorkspaceRoute } from "./workspace-ledger.ts";
const stamp = z.object({
  bindingId: z.string(),
  recoveryGeneration: z.int().positive(),
  operationId: z.uuid(),
});
const commandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("admit"),
    ticket: z.uuid(),
    bindingId: z.string(),
    roomId: z.string().min(1).optional(),
  }),
  z.object({ type: z.literal("release"), ticket: z.uuid() }),
  z.object({ type: z.literal("status") }),
  z.object({ type: z.literal("inspect"), operationId: z.uuid() }),
  z.object({ type: z.literal("reserve"), bindingId: z.string(), minimum: z.int().nonnegative() }),
  stamp.extend({ type: z.literal("candidate"), roomId: z.string().min(1).optional() }),
  stamp.extend({ type: z.literal("freeze"), supersedes: z.uuid().optional() }),
  stamp.extend({ type: z.literal("switch"), expiresAt: z.int().positive() }),
  stamp.extend({ type: z.literal("open"), expiresAt: z.int().positive() }),
]);
export type RecoveryCommand = z.input<typeof commandSchema>;
export function readLedger(storage: DurableObjectStorage, id: string) {
  const raw = storage.kv.get(KEY);
  if (raw === undefined) return null;
  return parseLedger(
    id,
    raw,
    (binding) =>
      storage.sql.exec("SELECT 1 FROM issued_bindings WHERE binding=?", binding).toArray()
        .length === 1,
  );
}
const KEY = "workspace-route-v1";

export async function captureRoute(
  storage: DurableObjectStorage,
  env: RecoveryBindings,
  id: string,
  fence?: { phase: "smoke" | "frozen"; operationId: string },
) {
  if (storage.sql.exec("SELECT 1 FROM active_work LIMIT 1").toArray().length) return null;
  const ledger = readLedger(storage, id);
  const route = await readRoute(env.DB, id);
  if (
    !ledger ||
    (ledger.pending &&
      !(
        fence?.phase === "smoke" &&
        ledger.pending.phase === "open" &&
        ledger.pending.operationId === fence.operationId
      )) ||
    route?.phase !== (fence?.phase ?? "open") ||
    (fence && route.operationId !== fence.operationId) ||
    !equal(ledger.route, route)
  )
    return null;
  return { ...route, taskNumberLimit: ledger.taskNumberLimit };
}

export function initializeRecovery(storage: DurableObjectStorage, id: string) {
  if (storage.kv.get(KEY) !== undefined) throw new Error("Workspace routing already initialized");
  storage.kv.put(KEY, { route: initialRoute(id), taskNumberLimit: 0 });
}

function equal(a: WorkspaceRoute, b: WorkspaceRoute) {
  return (
    a.workspaceId === b.workspaceId &&
    a.bindingId === b.bindingId &&
    a.operationId === b.operationId &&
    a.phase === b.phase &&
    a.recoveryGeneration === b.recoveryGeneration
  );
}

async function readRoute(db: D1Database, id: string) {
  const row = await db
    .prepare(`SELECT workspace_id workspaceId,binding_id bindingId,recovery_generation recoveryGeneration,
 operation_id operationId,phase FROM workspace_routes WHERE workspace_id=? AND NOT EXISTS
 (SELECT 1 FROM workspace_purges WHERE workspace_id=?)`)
    .bind(id, id)
    .first();
  const parsed = routeSchema.safeParse(row);
  return parsed.success ? parsed.data : null;
}

// Called inside the grant journal's input gate. Persist the exact CAS intent first so
// recovery from a lost reply only accepts the previous or the intended next binding.
export async function recoverWorkspace(
  storage: DurableObjectStorage,
  env: RecoveryBindings,
  id: string,
  raw: RecoveryCommand,
  proof: () => Promise<{
    hash: string;
    version: number;
    rosterVersion: number;
    deletedAt: number | null;
  } | null>,
) {
  const command = commandSchema.parse(raw);
  const sql = storage.sql;
  if (command.type === "release") {
    sql.exec("DELETE FROM active_work WHERE ticket=?", command.ticket);
    return null;
  }
  const ledger = readLedger(storage, id);
  const current = await readRoute(env.DB, id);
  if (!ledger || !current) return null;
  if (ledger.pending && equal(ledger.pending, current)) {
    ledger.route = current;
    delete ledger.pending;
    await storage.put(KEY, ledger);
  }
  if (!equal(ledger.route, current)) return null;
  // Only the exact private attempt can retry a pending CAS. Never expose
  // the pre-transition binding to public readers or admissions.
  if (command.type === "inspect")
    return ledger.pending && ledger.pending.operationId !== command.operationId
      ? null
      : {
          ...current,
          candidateGeneration: ledger.candidateGeneration ?? current.recoveryGeneration,
          candidateBinding: ledger.candidate,
        };
  if (command.type === "status") return ledger.pending ? null : current;
  if (command.type === "admit") {
    if (ledger.pending || current.phase !== "open" || command.bindingId !== current.bindingId)
      return null;
    const { ticket } = command;
    storage.transactionSync(() => {
      if (command.roomId)
        sql.exec(
          "INSERT OR IGNORE INTO routed_rooms VALUES(?,?)",
          command.bindingId,
          command.roomId,
        );
      sql.exec(
        "INSERT INTO active_work(ticket,binding,room) VALUES(?,?,?)",
        ticket,
        command.bindingId,
        command.roomId ?? null,
      );
    });
    return { ...current, ticket };
  }
  if (command.type === "reserve") {
    if (ledger.pending || current.phase !== "open" || current.bindingId !== command.bindingId)
      return null;
    // Only the same physical store can resume from its durable SQLite counter.
    // A replacement must skip every number the previous store could have issued.
    const previous = ledger.taskNumberReservation;
    const floor = Math.max(
      previous?.bindingId === current.bindingId ? previous.floor : ledger.taskNumberLimit,
      command.minimum,
    );
    if (floor + MAX_CREATE_TASK_BATCH_SIZE <= ledger.taskNumberLimit)
      return { ...current, floor, taskNumberLimit: ledger.taskNumberLimit };
    ledger.taskNumberReservation = { bindingId: current.bindingId, floor };
    ledger.taskNumberLimit = z
      .int()
      .positive()
      .parse(floor + 1024);
    await storage.put(KEY, ledger);
    return { ...current, floor, taskNumberLimit: ledger.taskNumberLimit };
  }
  const grants = await proof();
  if (!grants) return null;
  const transition = async (next: WorkspaceRoute) => {
    if (ledger.pending && !equal(next, ledger.pending))
      throw new Error("Conflicting Workspace transition");
    const deadline = Math.min(
      "expiresAt" in command ? command.expiresAt : Number.MAX_SAFE_INTEGER,
      grants.deletedAt === null
        ? Number.MAX_SAFE_INTEGER
        : grants.deletedAt + WORKSPACE_RESTORE_WINDOW_MS,
    );
    if (Date.now() >= deadline) throw new Error("Recovery approval expired");
    ledger.pending = next;
    await storage.put(KEY, ledger);
    const result =
      await env.DB.prepare(`UPDATE workspace_routes SET phase=?,operation_id=?,binding_id=?,recovery_generation=?
   WHERE workspace_id=? AND phase=? AND operation_id IS ? AND binding_id=? AND recovery_generation=?
   AND (julianday('now') - 2440587.5)*86400000 < ?
   AND EXISTS(SELECT 1 FROM workspaces WHERE id=? AND version=? AND roster_version=? AND deleted_at IS ?)
   AND NOT EXISTS(SELECT 1 FROM workspace_memberships m LEFT JOIN accounts a ON a.id=m.account_id
     WHERE m.workspace_id=workspace_routes.workspace_id AND (a.id IS NULL OR a.deleting<>0))
   AND NOT EXISTS(SELECT 1 FROM workspace_purges WHERE workspace_id=?)`)
        .bind(
          next.phase,
          next.operationId,
          next.bindingId,
          next.recoveryGeneration,
          id,
          current.phase,
          current.operationId,
          current.bindingId,
          current.recoveryGeneration,
          deadline,
          id,
          grants.version,
          grants.rosterVersion,
          grants.deletedAt,
          id,
        )
        .run();
    if (result.meta.changes !== 1) throw new Error("Workspace route changed");
    ledger.route = next;
    delete ledger.pending;
    await storage.put(KEY, ledger);
    return next;
  };
  if (
    command.type === "switch" &&
    current.phase === "smoke" &&
    current.operationId === command.operationId &&
    current.recoveryGeneration === ledger.candidateGeneration &&
    current.recoveryGeneration > command.recoveryGeneration &&
    current.bindingId === ledger.candidate
  )
    return current;
  if (
    current.bindingId !== command.bindingId ||
    command.recoveryGeneration !== current.recoveryGeneration
  )
    return null;
  if (
    command.type === "freeze" &&
    (current.phase === "open" ||
      (command.supersedes === current.operationId &&
        (current.phase === "frozen" || current.phase === "smoke")))
  ) {
    if (!ledger.pending) {
      sql.exec("INSERT INTO recovery_operations VALUES(?)", command.operationId);
      ledger.candidateGeneration = z
        .int()
        .positive()
        .parse(Math.max(current.recoveryGeneration, ledger.candidateGeneration ?? 0) + 1);
      ledger.candidate = id + "~" + crypto.randomUUID();
      sql.exec("INSERT INTO issued_bindings VALUES(?)", ledger.candidate);
      ledger.grantHash = grants.hash;
    }
    await transition({ ...current, phase: "freezing", operationId: command.operationId });
    return ledger.route;
  }
  if (command.operationId !== current.operationId || ledger.grantHash !== grants.hash) return null;
  if (command.type === "freeze" && current.phase === "freezing") {
    if (!(await reconcileWriters(storage, env, id))) return current;
    const store = env.WORKSPACE_STORE.getByName(current.bindingId);
    const sealed = await store.sealForRecovery(command.operationId);
    ledger.taskNumberLimit = Math.max(ledger.taskNumberLimit, sealed.taskNumber);
    for (const room of sealed.rooms)
      sql.exec("INSERT OR IGNORE INTO routed_rooms VALUES(?,?)", current.bindingId, room);
    for (const { room } of sql
      .exec<{ room: string }>("SELECT room FROM routed_rooms WHERE binding=?", current.bindingId)
      .toArray()) {
      await env.COLLAB_ROOM.getByName(current.bindingId + "/" + room).sealForRecovery(
        command.operationId,
      );
    }
    return transition({ ...current, phase: "frozen" });
  }
  if (command.type === "freeze" && current.phase === "frozen") return current;
  if (command.type === "candidate" && current.phase === "frozen" && ledger.candidate) {
    if (command.roomId)
      sql.exec("INSERT OR IGNORE INTO routed_rooms VALUES(?,?)", ledger.candidate, command.roomId);
    return {
      ...current,
      bindingId: ledger.candidate,
      recoveryGeneration: z.int().positive().parse(ledger.candidateGeneration),
      taskNumberLimit: ledger.taskNumberLimit,
    };
  }
  if (command.type === "switch" && current.phase === "frozen" && ledger.candidate) {
    return transition({
      ...current,
      phase: "smoke",
      bindingId: ledger.candidate,
      recoveryGeneration: z.int().positive().parse(ledger.candidateGeneration),
    });
  }
  if (command.type === "open" && current.phase === "smoke")
    return transition({ ...current, phase: "open" });
  return null;
}
