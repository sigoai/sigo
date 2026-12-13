import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import {
  replicaDatabaseFile,
  workspaceScopeKey,
  type WorkspaceReplicaScope,
} from "./workspace-replica-scope.ts";

export function readCachedReplica<T>(
  state: string,
  read: (database: DatabaseSync) => T,
): T | undefined {
  const path = join(state, replicaDatabaseFile);
  const parent = lstatSync(state, { throwIfNoEntry: false });
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  const uid = process.getuid?.();
  // The replica's driver protects the directory and may create the database with the user's umask.
  if (
    !parent?.isDirectory() ||
    parent.uid !== uid ||
    (parent.mode & 0o077) !== 0 ||
    !info.isFile() ||
    info.uid !== uid
  )
    throw new Error("The replica is outside private state.");
  // Bun's read-only SQLite cannot recreate a cleaned WAL. After shutdown the main file holds
  // the checkpoint, so it can be opened without journal access if it stays unchanged.
  const wal = path + "-wal";
  const hasWal = existsSync(wal);
  const file = pathToFileURL(path);
  if (!hasWal) file.searchParams.set("immutable", "1");
  // oxlint-disable-next-line sigo/sqlite-reader -- immutable URI handles a missing WAL without writing to the replica
  using database = new DatabaseSync(file, { readOnly: true, timeout: 0 });
  const result = read(database);
  if (!hasWal) {
    const current = lstatSync(path, { throwIfNoEntry: false });
    if (
      !current ||
      current.ino !== info.ino ||
      current.size !== info.size ||
      current.mtimeMs !== info.mtimeMs ||
      existsSync(wal)
    )
      throw new Error("The replica changed while reading its checkpoint.");
  }
  return result;
}

export function completionReceiptRevoked(state: string, scope: WorkspaceReplicaScope): boolean {
  try {
    return (
      readCachedReplica(
        state,
        (database) =>
          database
            .prepare("SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ? AND receipt_id = ?")
            .get(workspaceScopeKey(scope), scope.receiptId ?? "legacy") !== undefined,
      ) ?? false
    );
  } catch {
    return true;
  }
}
