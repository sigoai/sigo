import {
  runNamespaceMigrations,
  type NamespaceMigrationSet,
  type SqliteRow,
  type SqliteStore,
} from "@sigo/sqlite-store";

import {
  SEALED_WEBHOOK_NAMESPACE,
  SEALED_WEBHOOK_TABLE_PREFIX,
  sealedWebhookDeliverySchema,
  type SealedWebhookDelivery,
} from "../contract.ts";

export const SEALED_WEBHOOK_MAILBOX_MIGRATIONS: NamespaceMigrationSet = {
  namespace: SEALED_WEBHOOK_NAMESPACE,
  prefix: SEALED_WEBHOOK_TABLE_PREFIX,
  migrations: [
    {
      version: 1,
      name: "webhook_mailbox_table",
      sql: `
        CREATE TABLE webhook_mailbox (
          delivery_id TEXT PRIMARY KEY,
          route_id TEXT NOT NULL,
          bot_id TEXT NOT NULL,
          received_at INTEGER NOT NULL,
          version INTEGER NOT NULL,
          epk TEXT NOT NULL,
          ciphertext TEXT NOT NULL
        );

        CREATE INDEX webhook_mailbox_received_idx
          ON webhook_mailbox (received_at, delivery_id);
      `,
    },
    {
      version: 2,
      name: "webhook_mailbox_account",
      sql: "ALTER TABLE webhook_mailbox ADD COLUMN account_id TEXT;",
    },
  ],
};

/** Maximum sealed deliveries retained per environment mailbox to bound DO SQLite growth. */
export const MAX_QUEUED_WEBHOOKS_PER_ENVIRONMENT = 1_000;

function rowToDelivery(row: SqliteRow): SealedWebhookDelivery {
  return sealedWebhookDeliverySchema.parse({
    deliveryId: row["delivery_id"],
    routeId: row["route_id"],
    botId: row["bot_id"],
    receivedAt: row["received_at"],
    box: {
      version: row["version"],
      epk: row["epk"],
      ciphertext: row["ciphertext"],
    },
  });
}

export interface QueuedWebhook {
  deliveryId: string;
  routeId: string;
  receivedAt: number;
  accountId: string | null;
}

/**
 * Durable Object SQLite queue for X25519 sealed-box webhook deliveries (`EnvironmentRelay`).
 * Stores ONLY ephemeral public keys (`epk`), AES-256-GCM `ciphertext`, and opaque IDs—never
 * plaintext webhook headers, payloads, or signing secrets.
 */
export class SealedWebhookMailbox {
  private readonly store: SqliteStore;

  constructor(store: SqliteStore) {
    this.store = store;
    runNamespaceMigrations(this.store, [SEALED_WEBHOOK_MAILBOX_MIGRATIONS], {
      allowUnregisteredObjects: this.store.driver === "durable-object",
    });
  }

  queuedCount(): number {
    const row = this.store.get("SELECT COUNT(*) AS count FROM webhook_mailbox");
    const count = row?.["count"];
    return typeof count === "number" ? count : 0;
  }

  enqueue(
    delivery: SealedWebhookDelivery,
    accountId: string | null = null,
    discardWhenFull?: string,
  ): number {
    const parsed = sealedWebhookDeliverySchema.parse(delivery);
    return this.store.transaction((tx) => {
      const existing = tx.get(
        "SELECT delivery_id FROM webhook_mailbox WHERE delivery_id = ?",
        parsed.deliveryId,
      );
      if (existing) {
        const countRow = tx.get("SELECT COUNT(*) AS count FROM webhook_mailbox");
        return typeof countRow?.["count"] === "number" ? countRow["count"] : 0;
      }
      const countRow = tx.get("SELECT COUNT(*) AS count FROM webhook_mailbox");
      let currentCount = typeof countRow?.["count"] === "number" ? countRow["count"] : 0;
      if (currentCount >= MAX_QUEUED_WEBHOOKS_PER_ENVIRONMENT && discardWhenFull) {
        currentCount -= tx.run(
          "DELETE FROM webhook_mailbox WHERE delivery_id = ?",
          discardWhenFull,
        ).changes;
      }
      if (currentCount >= MAX_QUEUED_WEBHOOKS_PER_ENVIRONMENT) {
        throw new Error("Sealed webhook mailbox capacity exceeded.");
      }
      tx.run(
        `INSERT INTO webhook_mailbox (
          delivery_id, route_id, bot_id, received_at, version, epk, ciphertext, account_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        parsed.deliveryId,
        parsed.routeId,
        parsed.botId,
        parsed.receivedAt,
        parsed.box.version,
        parsed.box.epk,
        parsed.box.ciphertext,
        accountId,
      );
      return currentCount + 1;
    });
  }

  listPending(limit = 100): SealedWebhookDelivery[] {
    const safeLimit = Math.max(1, Math.min(limit, MAX_QUEUED_WEBHOOKS_PER_ENVIRONMENT));
    return this.store
      .all(
        `SELECT delivery_id, route_id, bot_id, received_at, version, epk, ciphertext
       FROM webhook_mailbox ORDER BY received_at ASC, delivery_id ASC LIMIT ?`,
        safeLimit,
      )
      .map(rowToDelivery);
  }

  deliveries(deliveryIds: readonly string[]): SealedWebhookDelivery[] {
    if (deliveryIds.length === 0) return [];
    return this.store
      .all(
        `SELECT delivery_id, route_id, bot_id, received_at, version, epk, ciphertext
       FROM webhook_mailbox
       WHERE delivery_id IN (SELECT value FROM json_each(?))
       ORDER BY received_at ASC, delivery_id ASC`,
        JSON.stringify(deliveryIds),
      )
      .map(rowToDelivery);
  }

  entries(): QueuedWebhook[] {
    return this.store
      .all(
        `SELECT delivery_id, route_id, received_at, account_id
       FROM webhook_mailbox ORDER BY received_at ASC, delivery_id ASC`,
      )
      .map((row) => {
        const {
          delivery_id: deliveryId,
          route_id: routeId,
          received_at: receivedAt,
          account_id: accountId,
        } = row;
        if (
          typeof deliveryId !== "string" ||
          typeof routeId !== "string" ||
          typeof receivedAt !== "number"
        ) {
          throw new Error("Invalid sealed webhook mailbox entry.");
        }
        return {
          deliveryId,
          routeId,
          receivedAt,
          accountId: typeof accountId === "string" ? accountId : null,
        };
      });
  }

  acknowledge(deliveryId: string): { acknowledged: boolean; queuedCount: number } {
    return this.store.transaction((tx) => {
      const result = tx.run("DELETE FROM webhook_mailbox WHERE delivery_id = ?", deliveryId);
      const countRow = tx.get("SELECT COUNT(*) AS count FROM webhook_mailbox");
      const queuedCount = typeof countRow?.["count"] === "number" ? countRow["count"] : 0;
      return { acknowledged: result.changes > 0, queuedCount };
    });
  }

  purgeRoute(routeId: string): number {
    const result = this.store.run("DELETE FROM webhook_mailbox WHERE route_id = ?", routeId);
    return result.changes;
  }
}
