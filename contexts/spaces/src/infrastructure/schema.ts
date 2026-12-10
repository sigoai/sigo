import {
  sql,
  type BuildColumns,
  type ColumnBuilderBase,
  type HasDefault,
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
  type SQLiteBooleanBuilderInitial,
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
 * `members_can_invite` lets Members invite people and approve Access requests (ADR-0052); on by default.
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
    membersCanInvite: HasDefault<NotNull<SQLiteBooleanBuilderInitial<"members_can_invite">>>;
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
    membersCanInvite: integer("members_can_invite", { mode: "boolean" }).notNull().default(true),
  },
  (table) => [
    uniqueIndex("spaces_owner_key_idx").on(table.ownerAccountId, table.key),
    index("spaces_deleted_at_idx").on(table.deletedAt),
  ],
);

/**
 * Active members of a Space, the Owner included (ADR-0052); leaving or removal deletes the row. The partial unique index
 * allows exactly one Owner per Space. `via` records how the person joined and `invited_by` who let them in (null for
 * the creator and for Invite link joins).
 */
export const spaceMemberships: Table<
  "space_memberships",
  {
    spaceId: NotNull<Text<"space_id">>;
    accountId: NotNull<Text<"account_id">>;
    role: NotNull<Text<"role">>;
    joinedAt: NotNull<Int<"joined_at">>;
    invitedBy: Text<"invited_by">;
    via: NotNull<Text<"via">>;
  }
> = sqliteTable(
  "space_memberships",
  {
    spaceId: text("space_id").notNull(),
    accountId: text("account_id").notNull(),
    role: text("role").notNull(),
    joinedAt: integer("joined_at").notNull(),
    invitedBy: text("invited_by"),
    via: text("via").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.spaceId, table.accountId] }),
    uniqueIndex("space_memberships_owner_idx")
      .on(table.spaceId)
      .where(sql`role = 'owner'`),
    index("space_memberships_account_idx").on(table.accountId),
    check("space_memberships_role_check", sql`role in ('owner', 'member', 'guest')`),
    check(
      "space_memberships_via_check",
      sql`via in ('created', 'invitation', 'link', 'request', 'transfer')`,
    ),
  ],
);

/**
 * Append-only membership history of a Space, shown to its Owner (ADR-0052). `kind` names what happened (`joined` so
 * far; later tickets add more), `actor_account_id` who did it, and the subject is an Account or, before it joins, an
 * invited email. Rows keep Account ids only, so a person who has left reads as `Former member`.
 */
export const spaceMemberEvents: Table<
  "space_member_events",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    spaceId: NotNull<Text<"space_id">>;
    kind: NotNull<Text<"kind">>;
    actorAccountId: Text<"actor_account_id">;
    subjectAccountId: Text<"subject_account_id">;
    subjectEmail: Text<"subject_email">;
    role: Text<"role">;
    via: Text<"via">;
    createdAt: NotNull<Int<"created_at">>;
  }
> = sqliteTable(
  "space_member_events",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    kind: text("kind").notNull(),
    actorAccountId: text("actor_account_id"),
    subjectAccountId: text("subject_account_id"),
    subjectEmail: text("subject_email"),
    role: text("role"),
    via: text("via"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("space_member_events_space_idx").on(table.spaceId, table.createdAt)],
);

/**
 * Email invitations to join a Space (ADR-0052). Single-use, revocable, and expiring after 7 days (derived from
 * `expires_at`, never stored as a status). Tokens are 32 random bytes stored only as lowercase SHA-256 hex. At most
 * one pending invitation exists per `(space_id, email)`; re-inviting rotates the token and extends `expires_at`.
 */
export const spaceInvitations: Table<
  "space_invitations",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    spaceId: NotNull<Text<"space_id">>;
    email: NotNull<Text<"email">>;
    role: NotNull<Text<"role">>;
    invitedBy: NotNull<Text<"invited_by">>;
    tokenHash: NotNull<Text<"token_hash">>;
    status: NotNull<Text<"status">>;
    expiresAt: NotNull<Int<"expires_at">>;
    createdAt: NotNull<Int<"created_at">>;
    respondedAt: Int<"responded_at">;
    acceptedBy: Text<"accepted_by">;
  }
> = sqliteTable(
  "space_invitations",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    email: text("email").notNull(),
    role: text("role").notNull(),
    invitedBy: text("invited_by").notNull(),
    tokenHash: text("token_hash").notNull(),
    status: text("status").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    respondedAt: integer("responded_at"),
    acceptedBy: text("accepted_by"),
  },
  (table) => [
    uniqueIndex("space_invitations_space_email_pending_idx")
      .on(table.spaceId, table.email)
      .where(sql`status = 'pending'`),
    uniqueIndex("space_invitations_token_hash_idx").on(table.tokenHash),
    index("space_invitations_space_status_idx").on(table.spaceId, table.status, table.createdAt),
    index("space_invitations_email_status_idx").on(table.email, table.status),
    index("space_invitations_inviter_created_idx").on(table.invitedBy, table.createdAt),
    check("space_invitations_role_check", sql`role in ('member', 'guest')`),
    check(
      "space_invitations_status_check",
      sql`status in ('pending', 'accepted', 'declined', 'revoked')`,
    ),
  ],
);

/**
 * Reusable Invite link for a Space (ADR-0052, SIGO-588). At most one link row per Space (`space_id` PK).
 * Tokens are 32 random bytes stored only as lowercase SHA-256 hex in `token_hash`. Disabling sets `enabled = false`
 * (blocking preview/join immediately while still allowing `Request access` to target the Space); re-enabling or
 * resetting rotates `token_hash` so the previous link stops working immediately.
 */
export const spaceInviteLinks: Table<
  "space_invite_links",
  {
    spaceId: IsPrimaryKey<NotNull<Text<"space_id">>>;
    tokenHash: NotNull<Text<"token_hash">>;
    enabled: HasDefault<NotNull<SQLiteBooleanBuilderInitial<"enabled">>>;
    role: NotNull<Text<"role">>;
    expires: NotNull<Text<"expires">>;
    expiresAt: Int<"expires_at">;
    createdBy: NotNull<Text<"created_by">>;
    createdAt: NotNull<Int<"created_at">>;
    updatedAt: NotNull<Int<"updated_at">>;
  }
> = sqliteTable(
  "space_invite_links",
  {
    spaceId: text("space_id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    role: text("role").notNull(),
    expires: text("expires").notNull(),
    expiresAt: integer("expires_at"),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("space_invite_links_token_hash_idx").on(table.tokenHash),
    check("space_invite_links_role_check", sql`role in ('member', 'guest')`),
    check("space_invite_links_expires_check", sql`expires in ('never', '1d', '7d', '30d')`),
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

/**
 * Account-scoped informational notifications shown in Inbox `Done` and cleared when read (ADR-0052).
 * `kind` names the event (`invitation_accepted`, `removed_from_space`; later tickets add more) and `payload` holds
 * a JSON snapshot so notifications stay readable even after removal or Space deletion.
 */
export const accountNotifications: Table<
  "account_notifications",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    accountId: NotNull<Text<"account_id">>;
    kind: NotNull<Text<"kind">>;
    payload: NotNull<Text<"payload">>;
    readAt: Int<"read_at">;
    createdAt: NotNull<Int<"created_at">>;
  }
> = sqliteTable(
  "account_notifications",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    kind: text("kind").notNull(),
    payload: text("payload").notNull(),
    readAt: integer("read_at"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("account_notifications_account_unread_idx").on(
      table.accountId,
      table.readAt,
      table.createdAt,
    ),
  ],
);

/**
 * Non-member requests to join a Space (ADR-0052, SIGO-589). At most one pending request exists per
 * `(space_id, account_id)` at a time (partial unique index), and callers may request at most once per Space per 24h.
 * Pending requests are derived directly into Inbox `Needs you` for everyone who may invite, and resolve everywhere
 * once approved, declined, or withdrawn.
 */
export const spaceAccessRequests: Table<
  "space_access_requests",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    spaceId: NotNull<Text<"space_id">>;
    accountId: NotNull<Text<"account_id">>;
    message: Text<"message">;
    status: NotNull<Text<"status">>;
    decidedBy: Text<"decided_by">;
    decidedAt: Int<"decided_at">;
    createdAt: NotNull<Int<"created_at">>;
  }
> = sqliteTable(
  "space_access_requests",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    accountId: text("account_id").notNull(),
    message: text("message"),
    status: text("status").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: integer("decided_at"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("space_access_requests_space_account_pending_idx")
      .on(table.spaceId, table.accountId)
      .where(sql`status = 'pending'`),
    index("space_access_requests_space_status_idx").on(
      table.spaceId,
      table.status,
      table.createdAt,
    ),
    index("space_access_requests_account_space_created_idx").on(
      table.accountId,
      table.spaceId,
      table.createdAt,
    ),
    check(
      "space_access_requests_status_check",
      sql`status in ('pending', 'approved', 'declined', 'withdrawn')`,
    ),
  ],
);

/**
 * Ownership transfer requests for a Space (ADR-0046, ADR-0052). At most one pending transfer exists per Space,
 * enforced by the partial unique index; accepting swaps the two membership rows and `spaces.owner_account_id` in one
 * D1 batch.
 */
export const spaceOwnershipTransfers: Table<
  "space_ownership_transfers",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    spaceId: NotNull<Text<"space_id">>;
    fromAccountId: NotNull<Text<"from_account_id">>;
    toAccountId: NotNull<Text<"to_account_id">>;
    status: NotNull<Text<"status">>;
    createdAt: NotNull<Int<"created_at">>;
    respondedAt: Int<"responded_at">;
  }
> = sqliteTable(
  "space_ownership_transfers",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    fromAccountId: text("from_account_id").notNull(),
    toAccountId: text("to_account_id").notNull(),
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
    respondedAt: integer("responded_at"),
  },
  (table) => [
    uniqueIndex("space_ownership_transfers_space_pending_idx")
      .on(table.spaceId)
      .where(sql`status = 'pending'`),
    index("space_ownership_transfers_to_status_idx").on(
      table.toAccountId,
      table.status,
      table.createdAt,
    ),
    index("space_ownership_transfers_space_status_idx").on(
      table.spaceId,
      table.status,
      table.createdAt,
    ),
    check(
      "space_ownership_transfers_status_check",
      sql`status in ('pending', 'accepted', 'declined', 'canceled')`,
    ),
  ],
);
