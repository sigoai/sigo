import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";
import type { SyncWriteContext } from "@sigo/sync-store";
import { z } from "zod";

import {
  EXPLAINER_PUBLIC_REQUEST_COLLECTION,
  explainerPublicRequestSchema,
  explainerReadReceiptSchema,
  type ExplainerPublicRequest,
  type ExplainerReadReceipt,
} from "./agent-access-contract.ts";

export const explainerAgentAccessMigrations: NamespaceMigrationSet = {
  namespace: "explainer-agent-access",
  prefix: "explaineraccess_",
  migrations: [
    {
      version: 1,
      name: "create_agent_public_requests_and_read_receipts",
      sql: `
        CREATE TABLE explaineraccess_public_requests (
          id TEXT NOT NULL REFERENCES explainer_summaries(id) ON DELETE CASCADE,
          version INTEGER NOT NULL,
          request_id TEXT NOT NULL UNIQUE,
          pending INTEGER NOT NULL CHECK(pending IN (0, 1)),
          payload TEXT NOT NULL,
          PRIMARY KEY (id, version)
        );
        CREATE UNIQUE INDEX explaineraccess_pending_requests
          ON explaineraccess_public_requests (id) WHERE pending = 1;
        CREATE TABLE explaineraccess_read_receipts (
          receipt_id TEXT PRIMARY KEY,
          id TEXT NOT NULL REFERENCES explainer_summaries(id) ON DELETE CASCADE,
          read_at INTEGER NOT NULL,
          payload TEXT NOT NULL
        );
        CREATE INDEX explaineraccess_receipts_by_explainer
          ON explaineraccess_read_receipts (id, read_at, receipt_id);
      `,
    },
  ],
};

const payloadSchema = z.object({ payload: z.string() });

function decodeRequest(row: unknown): ExplainerPublicRequest {
  return explainerPublicRequestSchema.parse(JSON.parse(payloadSchema.parse(row).payload));
}

export function readPublicRequest(
  db: SqliteExecutor,
  id: string,
): ExplainerPublicRequest | undefined {
  const row = db.get(
    "SELECT payload FROM explaineraccess_public_requests WHERE id = ? AND pending = 1",
    id,
  );
  return row ? decodeRequest(row) : undefined;
}

export function listPublicRequests(db: SqliteExecutor): ExplainerPublicRequest[] {
  return db
    .all("SELECT payload FROM explaineraccess_public_requests WHERE pending = 1 ORDER BY id")
    .map(decodeRequest);
}

export function hasPublicRequest(
  db: SqliteExecutor,
  { id, version, requestId }: Pick<ExplainerPublicRequest, "id" | "version" | "requestId">,
): boolean {
  return Boolean(
    db.get(
      "SELECT id FROM explaineraccess_public_requests WHERE (id = ? AND version = ?) OR request_id = ?",
      id,
      version,
      requestId,
    ),
  );
}

export function writePublicRequest(
  system: SyncWriteContext,
  request: ExplainerPublicRequest,
): void {
  const { id, version, requestId } = request;
  system.tx.run("UPDATE explaineraccess_public_requests SET pending = 0 WHERE id = ?", id);
  system.tx.run(
    "INSERT INTO explaineraccess_public_requests VALUES (?, ?, ?, 1, ?)",
    id,
    version,
    requestId,
    JSON.stringify(request),
  );
  system.emitChange({
    collection: EXPLAINER_PUBLIC_REQUEST_COLLECTION,
    op: "upsert",
    entityId: id,
    payload: request,
  });
}

export function settlePublicRequest(system: SyncWriteContext, id: string): void {
  if (!readPublicRequest(system.tx, id)) return;
  system.tx.run("UPDATE explaineraccess_public_requests SET pending = 0 WHERE id = ?", id);
  system.emitChange({
    collection: EXPLAINER_PUBLIC_REQUEST_COLLECTION,
    op: "delete",
    entityId: id,
    payload: null,
  });
}

export function writeExplainerReadReceipt(db: SqliteExecutor, receipt: ExplainerReadReceipt): void {
  db.run(
    "INSERT INTO explaineraccess_read_receipts VALUES (?, ?, ?, ?)",
    receipt.receiptId,
    receipt.id,
    receipt.readAt,
    JSON.stringify(receipt),
  );
}

export function listExplainerReadReceipts(db: SqliteExecutor, id: string): ExplainerReadReceipt[] {
  return db
    .all(
      "SELECT payload FROM explaineraccess_read_receipts WHERE id = ? ORDER BY read_at DESC, receipt_id DESC LIMIT 200",
      id,
    )
    .map((row) => explainerReadReceiptSchema.parse(JSON.parse(payloadSchema.parse(row).payload)));
}
