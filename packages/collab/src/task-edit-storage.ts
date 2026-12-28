import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import { readMeta, writeMeta } from "./server-schema.ts";

export interface PreparedTaskEdit {
  readonly mutationId: string;
  readonly accountId: string;
  readonly update: string;
}
const preparedTaskEditSchema: z.ZodType<PreparedTaskEdit> = z.object({
  mutationId: z.string(),
  accountId: z.string(),
  update: z.base64(),
});

const editKey = "prepared_task_edit";

export class TaskEditStorage {
  private readonly store: SqliteStore;

  constructor(store: SqliteStore) {
    this.store = store;
  }

  read(): PreparedTaskEdit | null {
    const raw = readMeta(this.store, editKey);
    return raw ? preparedTaskEditSchema.parse(JSON.parse(raw)) : null;
  }

  prepare(edit: PreparedTaskEdit): void {
    this.store.transaction((tx) => writeMeta(tx, editKey, JSON.stringify(edit)));
  }

  clear(tx: SqliteExecutor = this.store): void {
    writeMeta(tx, editKey, "");
  }
}
