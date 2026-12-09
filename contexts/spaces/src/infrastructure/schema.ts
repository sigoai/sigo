import {
  sql,
  type BuildColumns,
  type ColumnBuilderBase,
  type IsPrimaryKey,
  type NotNull,
} from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteIntegerBuilderInitial,
  type SQLiteTableWithColumns,
  type SQLiteTextBuilderInitial,
} from "drizzle-orm/sqlite-core";

// Tables owned by `@sigo/spaces` in the shared Cloud D1 database (ADR-0045).
// Explicit snake_case columns; timestamps are epoch-millisecond integers; explicit types satisfy isolatedDeclarations.

type Text<N extends string> = SQLiteTextBuilderInitial<
  N,
  [string, ...string[]],
  number | undefined
>;
type Int<N extends string> = SQLiteIntegerBuilderInitial<N>;
type Table<N extends string, C extends Record<string, ColumnBuilderBase>> = SQLiteTableWithColumns<{
  name: N;
  schema: undefined;
  columns: BuildColumns<N, C, "sqlite">;
  dialect: "sqlite";
}>;

/**
 * Spaces. `owner_account_id` mirrors the single Owner membership so the per-Owner key unique index and the
 * 100-live-Space limit need no join; ownership transfer updates it with the two membership rows in one batch.
 * `deleted_at` marks a soft-deleted Space that stays restorable (and keeps its key reserved) for 7 days.
 */
export const spaces: Table<
  "spaces",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    ownerAccountId: NotNull<Text<"owner_account_id">>;
    name: NotNull<Text<"name">>;
    key: NotNull<Text<"key">>;
    color: NotNull<Text<"color">>;
    version: NotNull<Int<"version">>;
    createdAt: NotNull<Int<"created_at">>;
    updatedAt: NotNull<Int<"updated_at">>;
    deletedAt: Int<"deleted_at">;
  }
> = sqliteTable(
  "spaces",
  {
    id: text("id").primaryKey(),
    ownerAccountId: text("owner_account_id").notNull(),
    name: text("name").notNull(),
    key: text("key").notNull(),
    color: text("color").notNull(),
    version: integer("version").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (table) => [
    uniqueIndex("spaces_owner_key_idx").on(table.ownerAccountId, table.key),
    index("spaces_deleted_at_idx").on(table.deletedAt),
  ],
);

/** Every member of a Space, the Owner included; the partial unique index allows exactly one Owner per Space. */
export const spaceMemberships: Table<
  "space_memberships",
  {
    spaceId: NotNull<Text<"space_id">>;
    accountId: NotNull<Text<"account_id">>;
    role: NotNull<Text<"role">>;
    joinedAt: NotNull<Int<"joined_at">>;
  }
> = sqliteTable(
  "space_memberships",
  {
    spaceId: text("space_id").notNull(),
    accountId: text("account_id").notNull(),
    role: text("role").notNull(),
    joinedAt: integer("joined_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.spaceId, table.accountId] }),
    uniqueIndex("space_memberships_owner_idx")
      .on(table.spaceId)
      .where(sql`role = 'owner'`),
    index("space_memberships_account_idx").on(table.accountId),
  ],
);

/** Former keys of a Space, kept reserved for its Owner so old Task numbers and links keep resolving. */
export const spaceKeyAliases: Table<
  "space_key_aliases",
  {
    spaceId: NotNull<Text<"space_id">>;
    ownerAccountId: NotNull<Text<"owner_account_id">>;
    key: NotNull<Text<"key">>;
    retiredAt: NotNull<Int<"retired_at">>;
  }
> = sqliteTable(
  "space_key_aliases",
  {
    spaceId: text("space_id").notNull(),
    ownerAccountId: text("owner_account_id").notNull(),
    key: text("key").notNull(),
    retiredAt: integer("retired_at").notNull(),
  },
  (table) => [
    uniqueIndex("space_key_aliases_owner_key_idx").on(table.ownerAccountId, table.key),
    index("space_key_aliases_space_idx").on(table.spaceId),
  ],
);
