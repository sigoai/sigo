import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  descriptionConversionTargetSchema,
  type DescriptionConversionTarget,
} from "./task-description-conversion.ts";

type AppliedConversion =
  | { readonly kind: "replaced"; readonly targets: readonly DescriptionConversionTarget[] }
  | { readonly kind: "source_conflict" };

export type DescriptionConversionReceipt =
  | AppliedConversion
  | {
      readonly kind: "prepared";
      readonly prior: AppliedConversion;
      readonly actorId: string;
      readonly update: string | null;
    }
  | { readonly kind: "undo_rejected"; readonly prior: AppliedConversion; readonly message: string }
  | { readonly kind: "undone" };

const appliedSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("replaced"),
    targets: z.array(descriptionConversionTargetSchema).min(1).max(50),
  }),
  z.object({ kind: z.literal("source_conflict") }),
]);

const conversionReceiptSchema: z.ZodType<DescriptionConversionReceipt> = z.union([
  appliedSchema,
  z.object({
    kind: z.literal("prepared"),
    prior: appliedSchema,
    actorId: z.string(),
    update: z.base64().nullable(),
  }),
  z.object({
    kind: z.literal("undo_rejected"),
    prior: appliedSchema,
    message: z.string(),
  }),
  z.object({ kind: z.literal("undone") }),
]);

export function parseDescriptionConversionReceipt(value: unknown): DescriptionConversionReceipt {
  const row = z.object({ receipt_json: z.string() }).parse(value);
  return conversionReceiptSchema.parse(JSON.parse(row.receipt_json));
}

export function writeDescriptionConversionReceipt(
  tx: SqliteExecutor,
  operationId: string,
  receipt: DescriptionConversionReceipt,
): void {
  tx.run(
    `INSERT INTO collab_description_conversions (operation_id, phase, receipt_json) VALUES (?, ?, ?)
       ON CONFLICT(operation_id) DO UPDATE SET phase = excluded.phase, receipt_json = excluded.receipt_json`,
    operationId,
    receipt.kind,
    JSON.stringify(receipt),
  );
}

export class DescriptionConversionStorage {
  readonly #store: SqliteStore;

  constructor(store: SqliteStore) {
    this.#store = store;
  }

  read(operationId: string): DescriptionConversionReceipt | null {
    const row = this.#store.get(
      "SELECT receipt_json FROM collab_description_conversions WHERE operation_id = ?",
      operationId,
    );
    return row ? parseDescriptionConversionReceipt(row) : null;
  }

  preparedUndoId(): string | null {
    const row = this.#store.get(
      "SELECT operation_id FROM collab_description_conversions WHERE phase = 'prepared'",
    );
    return typeof row?.["operation_id"] === "string" ? row["operation_id"] : null;
  }

  save(operationId: string, receipt: DescriptionConversionReceipt): void {
    this.#store.transaction((tx) => writeDescriptionConversionReceipt(tx, operationId, receipt));
  }
}
