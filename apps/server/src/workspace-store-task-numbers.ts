import type { SqliteStore } from "@sigo/sqlite-store";
import { MAX_CREATE_TASK_BATCH_SIZE } from "@sigo/tasks/contract";

import { workspaceIdOf, type GrantNamespace } from "./workspace-admission.ts";

export class TaskNumbers {
  private readonly ctx: DurableObjectState;
  private readonly grants: GrantNamespace;
  private readonly store: SqliteStore;
  constructor(ctx: DurableObjectState, grants: GrantNamespace, store: SqliteStore) {
    this.ctx = ctx;
    this.grants = grants;
    this.store = store;
  }
  private taskNumberLimit = 0;
  taskNumber() {
    const n =
      this.store.get("SELECT value FROM ws_counters WHERE name='task_number'")?.["value"] ?? 0;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
      throw new Error("Invalid Task counter");
    return n;
  }

  // Reserve before entering the synchronous SQLite transaction. A cold start
  // skips the remainder of the previous reservation, including on a new branch.
  async reserveTasks() {
    if (this.taskNumber() + MAX_CREATE_TASK_BATCH_SIZE <= this.taskNumberLimit) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      const minimum = this.taskNumber();
      if (minimum + MAX_CREATE_TASK_BATCH_SIZE <= this.taskNumberLimit) return;
      const bindingId = this.ctx.id.name;
      if (!bindingId) throw new Error("Missing Task binding");
      const id = workspaceIdOf(bindingId);
      const grant = await this.grants.getByName(id).recovery(id, {
        type: "reserve",
        bindingId,
        minimum,
      });
      if (!grant || !("floor" in grant)) throw new Error("Task allocation unavailable");
      this.store.run(
        "INSERT INTO ws_counters(name,value) VALUES('task_number',?) ON CONFLICT(name) DO UPDATE SET value=MAX(value,excluded.value)",
        grant.floor,
      );
      this.taskNumberLimit = grant.taskNumberLimit;
    });
  }
}
