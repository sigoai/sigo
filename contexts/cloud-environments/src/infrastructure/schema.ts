import {
  sql,
  type BuildColumns,
  type ColumnBuilderBase,
  type IsPrimaryKey,
  type NotNull,
} from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteIntegerBuilderInitial,
  type SQLiteTableWithColumns,
  type SQLiteTextBuilderInitial,
  type SQLiteTimestampBuilderInitial,
} from "drizzle-orm/sqlite-core";

// Tables owned by `@sigo/cloud-environments` in the shared Cloud D1 database (ADR-0030, ADR-0031).
// All column names use explicit snake_case; explicit type aliases satisfy isolatedDeclarations.
// Zero-knowledge invariant: NO plaintext conversations, webhook payloads/headers/secrets,
// OAuth tokens, or Bot SOUL/MEMORY files are ever stored in these tables.

type Text<N extends string> = SQLiteTextBuilderInitial<
  N,
  [string, ...string[]],
  number | undefined
>;
type Int<N extends string> = SQLiteIntegerBuilderInitial<N>;
type Timestamp<N extends string> = SQLiteTimestampBuilderInitial<N>;
type Table<N extends string, C extends Record<string, ColumnBuilderBase>> = SQLiteTableWithColumns<{
  name: N;
  schema: undefined;
  columns: BuildColumns<N, C, "sqlite">;
  dialect: "sqlite";
}>;

const timestamp = <N extends string>(name: N): Timestamp<N> =>
  integer(name, { mode: "timestamp_ms" });

/** Recorded Account objects awaiting R2 deletion after Cloud rows have been removed. */
export const cloudAccountDeletionObjects: Table<
  "cloud_account_deletion_objects",
  {
    accountId: NotNull<Text<"account_id">>;
    objectKey: NotNull<Text<"object_key">>;
  }
> = sqliteTable(
  "cloud_account_deletion_objects",
  {
    accountId: text("account_id").notNull(),
    objectKey: text("object_key").notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.objectKey] })],
);

/** Registry of provisioned Cloud environments and their last known lifecycle state and R2 backup key. */
export const cloudEnvironments: Table<
  "cloud_environments",
  {
    environmentId: IsPrimaryKey<NotNull<Text<"environment_id">>>;
    accountId: NotNull<Text<"account_id">>;
    name: NotNull<Text<"name">>;
    state: NotNull<Text<"state">>;
    activeBackupKey: Text<"active_backup_key">;
    createdAt: NotNull<Timestamp<"created_at">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "cloud_environments",
  {
    environmentId: text("environment_id").primaryKey(),
    accountId: text("account_id").notNull(),
    name: text("name").notNull(),
    state: text("state").notNull(),
    activeBackupKey: text("active_backup_key"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [index("cloud_environments_account_id_idx").on(table.accountId)],
);

/** Account-scoped cloud runtime plan and daily allowance (ADR-0046, Decision 0054). An account without a row is Free. */
export const cloudAccountPlans: Table<
  "cloud_account_plans",
  {
    accountId: IsPrimaryKey<NotNull<Text<"account_id">>>;
    plan: NotNull<Text<"plan">>;
    dailyLimitSeconds: NotNull<Int<"daily_limit_seconds">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "cloud_account_plans",
  {
    accountId: text("account_id").primaryKey(),
    plan: text("plan").notNull(),
    dailyLimitSeconds: integer("daily_limit_seconds").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  () => [check("cloud_account_plans_plan_check", sql`plan in ('free', 'pro', 'max')`)],
);

/** Daily aggregated active container runtime bucket per account (`YYYY-MM-DD` UTC). */
export const cloudRuntimeBuckets: Table<
  "cloud_runtime_buckets",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    accountId: NotNull<Text<"account_id">>;
    day: NotNull<Text<"day">>;
    plan: NotNull<Text<"plan">>;
    limitSeconds: NotNull<Int<"limit_seconds">>;
    usedSeconds: NotNull<Int<"used_seconds">>;
    warningNotifiedAt: Timestamp<"warning_notified_at">;
    exhaustedAt: Timestamp<"exhausted_at">;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "cloud_runtime_buckets",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    day: text("day").notNull(),
    plan: text("plan").notNull(),
    limitSeconds: integer("limit_seconds").notNull(),
    usedSeconds: integer("used_seconds").notNull(),
    warningNotifiedAt: timestamp("warning_notified_at"),
    exhaustedAt: timestamp("exhausted_at"),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("cloud_runtime_buckets_account_day_idx").on(table.accountId, table.day),
    check("cloud_runtime_buckets_plan_check", sql`plan in ('free', 'pro', 'max')`),
  ],
);

/** Idempotent container runtime settlement ledger keyed by `settlement_id`. */
export const cloudRuntimeLedger: Table<
  "cloud_runtime_ledger",
  {
    settlementId: IsPrimaryKey<NotNull<Text<"settlement_id">>>;
    accountId: NotNull<Text<"account_id">>;
    environmentId: NotNull<Text<"environment_id">>;
    day: NotNull<Text<"day">>;
    seconds: NotNull<Int<"seconds">>;
    recordedAt: NotNull<Timestamp<"recorded_at">>;
  }
> = sqliteTable(
  "cloud_runtime_ledger",
  {
    settlementId: text("settlement_id").primaryKey(),
    accountId: text("account_id").notNull(),
    environmentId: text("environment_id").notNull(),
    day: text("day").notNull(),
    seconds: integer("seconds").notNull(),
    recordedAt: timestamp("recorded_at").notNull(),
  },
  (table) => [
    index("cloud_runtime_ledger_account_day_idx").on(table.accountId, table.day),
    index("cloud_runtime_ledger_environment_idx").on(table.environmentId, table.recordedAt),
  ],
);

/**
 * Webhook ingress routing table: stores only SHA-256 `token_hash` and the target environment's
 * X25519 `ingress_public_key`. Raw webhook tokens and third-party HMAC secrets never enter D1.
 */
export const webhookRoutes: Table<
  "webhook_routes",
  {
    routeId: IsPrimaryKey<NotNull<Text<"route_id">>>;
    tokenHash: NotNull<Text<"token_hash">>;
    accountId: NotNull<Text<"account_id">>;
    botId: NotNull<Text<"bot_id">>;
    environmentId: NotNull<Text<"environment_id">>;
    ingressPublicKey: NotNull<Text<"ingress_public_key">>;
    createdAt: NotNull<Timestamp<"created_at">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "webhook_routes",
  {
    routeId: text("route_id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    accountId: text("account_id").notNull(),
    botId: text("bot_id").notNull(),
    environmentId: text("environment_id").notNull(),
    ingressPublicKey: text("ingress_public_key").notNull(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    index("webhook_routes_environment_idx").on(table.environmentId),
    index("webhook_routes_account_idx").on(table.accountId),
  ],
);

/** Opaque environment-key-encrypted Bot sidebar metadata served without waking a Cloud environment. */
export const botPresenceSnapshots: Table<
  "bot_presence_snapshots",
  {
    environmentId: IsPrimaryKey<NotNull<Text<"environment_id">>>;
    accountId: NotNull<Text<"account_id">>;
    snapshotSeq: NotNull<Int<"snapshot_seq">>;
    keyId: Text<"key_id">;
    ciphertext: NotNull<Text<"ciphertext">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "bot_presence_snapshots",
  {
    environmentId: text("environment_id").primaryKey(),
    accountId: text("account_id").notNull(),
    snapshotSeq: integer("snapshot_seq").notNull(),
    keyId: text("key_id"),
    ciphertext: text("ciphertext").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [index("bot_presence_snapshots_account_idx").on(table.accountId)],
);

/** Metadata index for R2-stored encrypted Bot read snapshots served without waking a Cloud environment. */
export const botReadSnapshots: Table<
  "bot_read_snapshots",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    environmentId: NotNull<Text<"environment_id">>;
    accountId: NotNull<Text<"account_id">>;
    botId: NotNull<Text<"bot_id">>;
    snapshotSeq: NotNull<Int<"snapshot_seq">>;
    r2Key: NotNull<Text<"r2_key">>;
    contentHash: NotNull<Text<"content_hash">>;
    byteLength: NotNull<Int<"byte_length">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "bot_read_snapshots",
  {
    id: text("id").primaryKey(),
    environmentId: text("environment_id").notNull(),
    accountId: text("account_id").notNull(),
    botId: text("bot_id").notNull(),
    snapshotSeq: integer("snapshot_seq").notNull(),
    r2Key: text("r2_key").notNull(),
    contentHash: text("content_hash").notNull(),
    byteLength: integer("byte_length").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("bot_read_snapshots_env_bot_idx").on(table.environmentId, table.botId),
    index("bot_read_snapshots_account_idx").on(table.accountId),
  ],
);

/** Account-scoped projections allow Environment ownership to change without sharing history. */
export const accountBotPresenceSnapshots: Table<
  "account_bot_presence_snapshots",
  {
    environmentId: NotNull<Text<"environment_id">>;
    accountId: NotNull<Text<"account_id">>;
    snapshotSeq: NotNull<Int<"snapshot_seq">>;
    keyId: Text<"key_id">;
    ciphertext: NotNull<Text<"ciphertext">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
    readTokenHash: Text<"read_token_hash">;
  }
> = sqliteTable(
  "account_bot_presence_snapshots",
  {
    environmentId: text("environment_id").notNull(),
    accountId: text("account_id").notNull(),
    snapshotSeq: integer("snapshot_seq").notNull(),
    keyId: text("key_id"),
    ciphertext: text("ciphertext").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    /** SHA-256 of the token that a device presents to read snapshots. `null` from an earlier daemon. */
    readTokenHash: text("read_token_hash"),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.environmentId] })],
);

export const accountBotReadSnapshots: Table<
  "account_bot_read_snapshots",
  {
    environmentId: NotNull<Text<"environment_id">>;
    accountId: NotNull<Text<"account_id">>;
    botId: NotNull<Text<"bot_id">>;
    snapshotSeq: NotNull<Int<"snapshot_seq">>;
    r2Key: NotNull<Text<"r2_key">>;
    contentHash: NotNull<Text<"content_hash">>;
    byteLength: NotNull<Int<"byte_length">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "account_bot_read_snapshots",
  {
    environmentId: text("environment_id").notNull(),
    accountId: text("account_id").notNull(),
    botId: text("bot_id").notNull(),
    snapshotSeq: integer("snapshot_seq").notNull(),
    r2Key: text("r2_key").notNull(),
    contentHash: text("content_hash").notNull(),
    byteLength: integer("byte_length").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.environmentId, table.botId] })],
);
