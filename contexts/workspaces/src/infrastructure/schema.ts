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
  type SQLiteTextBuilderInitial as TextBuilder,
} from "drizzle-orm/sqlite-core";

// Tables owned by `@sigo/workspaces` in the shared Cloud D1 database (ADR-0045).
// Explicit snake_case columns; timestamps are epoch-millisecond integers; explicit types satisfy isolatedDeclarations.

type Text<N extends string> = TextBuilder<N, [string, ...string[]], number | undefined>;
type Int<N extends string> = SQLiteIntegerBuilderInitial<N>;
type Table<N extends string, C extends Record<string, ColumnBuilderBase>> = SQLiteTableWithColumns<{
  name: N;
  schema: undefined;
  columns: BuildColumns<N, C, "sqlite">;
  dialect: "sqlite";
}>;

/**
 * Workspaces. `owner_account_id` mirrors the single Owner membership so the per-Owner key unique index and the
 * 100-live-Workspace limit need no join; ownership transfer updates it with the two membership rows in one batch.
 * `deleted_at` marks a soft-deleted Workspace that stays restorable (and keeps its key reserved) for 7 days.
 * `members_can_invite` lets Members invite people and approve Access requests (ADR-0052); on by default.
 */
export const workspaces: Table<
  "workspaces",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    ownerAccountId: NotNull<Text<"owner_account_id">>;
    name: NotNull<Text<"name">>;
    key: NotNull<Text<"key">>;
    color: NotNull<Text<"color">>;
    version: NotNull<Int<"version">>;
    rosterVersion: HasDefault<NotNull<Int<"roster_version">>>;
    createdAt: NotNull<Int<"created_at">>;
    updatedAt: NotNull<Int<"updated_at">>;
    deletedAt: Int<"deleted_at">;
    membersCanInvite: HasDefault<NotNull<SQLiteBooleanBuilderInitial<"members_can_invite">>>;
  }
> = sqliteTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    ownerAccountId: text("owner_account_id").notNull(),
    name: text("name").notNull(),
    key: text("key").notNull(),
    color: text("color").notNull(),
    version: integer("version").notNull(),
    rosterVersion: integer("roster_version").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
    membersCanInvite: integer("members_can_invite", { mode: "boolean" }).notNull().default(true),
  },
  (table) => [
    uniqueIndex("workspaces_owner_key_idx").on(table.ownerAccountId, table.key),
    index("workspaces_deleted_at_idx").on(table.deletedAt),
  ],
);

/**
 * Membership survives a pause. Leaving or removal deletes the row. Each Workspace has one Owner.
 * `via` records how the person joined and `invited_by` who let them in (null for creation and Invite links).
 */
export const workspaceMemberships: Table<
  "workspace_memberships",
  {
    workspaceId: NotNull<Text<"workspace_id">>;
    accountId: NotNull<Text<"account_id">>;
    role: NotNull<Text<"role">>;
    paused: HasDefault<NotNull<Int<"paused">>>;
    verifiedAt: Int<"verified_at">;
    joinedAt: NotNull<Int<"joined_at">>;
    invitedBy: Text<"invited_by">;
    via: NotNull<Text<"via">>;
  }
> = sqliteTable(
  "workspace_memberships",
  {
    workspaceId: text("workspace_id").notNull(),
    accountId: text("account_id").notNull(),
    role: text("role").notNull(),
    verifiedAt: integer("verified_at"),
    paused: integer("paused").notNull().default(0),
    joinedAt: integer("joined_at").notNull(),
    invitedBy: text("invited_by"),
    via: text("via").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.accountId] }),
    uniqueIndex("workspace_memberships_owner_idx")
      .on(table.workspaceId)
      .where(sql`role = 'owner'`),
    index("workspace_memberships_account_idx").on(table.accountId),
    check("workspace_memberships_role_check", sql`role in ('owner', 'member', 'guest')`),
    check(
      "workspace_memberships_via_check",
      sql`via in ('created', 'invitation', 'link', 'request', 'transfer')`,
    ),
  ],
);

/**
 * Append-only membership history of a Workspace, shown to its Owner (ADR-0052). `kind` names what happened (`joined` so
 * far; later tickets add more), `actor_account_id` who did it, and the subject is an Account or, before it joins, an
 * invited email. Rows keep Account ids only, so a person who has left reads as `Former member`.
 */
export const workspaceMemberEvents: Table<
  "workspace_member_events",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    workspaceId: NotNull<Text<"workspace_id">>;
    kind: NotNull<Text<"kind">>;
    actorAccountId: Text<"actor_account_id">;
    subjectAccountId: Text<"subject_account_id">;
    subjectEmail: Text<"subject_email">;
    role: Text<"role">;
    via: Text<"via">;
    createdAt: NotNull<Int<"created_at">>;
  }
> = sqliteTable(
  "workspace_member_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    kind: text("kind").notNull(),
    actorAccountId: text("actor_account_id"),
    subjectAccountId: text("subject_account_id"),
    subjectEmail: text("subject_email"),
    role: text("role"),
    via: text("via"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("workspace_member_events_workspace_idx").on(table.workspaceId, table.createdAt),
  ],
);

/**
 * Email invitations to join a Workspace (ADR-0052). Single-use, revocable, and expiring after 7 days (derived from
 * `expires_at`, never stored as a status). Tokens are 32 random bytes stored only as lowercase SHA-256 hex. At most
 * one pending invitation exists per `(workspace_id, email)`; re-inviting rotates the token and extends `expires_at`.
 */
export const workspaceInvitations: Table<
  "workspace_invitations",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    workspaceId: NotNull<Text<"workspace_id">>;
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
  "workspace_invitations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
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
    uniqueIndex("workspace_invitations_workspace_email_pending_idx")
      .on(table.workspaceId, table.email)
      .where(sql`status = 'pending'`),
    uniqueIndex("workspace_invitations_token_hash_idx").on(table.tokenHash),
    index("workspace_invitations_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.createdAt,
    ),
    index("workspace_invitations_email_status_idx").on(table.email, table.status),
    index("workspace_invitations_inviter_created_idx").on(table.invitedBy, table.createdAt),
    check("workspace_invitations_role_check", sql`role in ('member', 'guest')`),
    check(
      "workspace_invitations_status_check",
      sql`status in ('pending', 'accepted', 'declined', 'revoked')`,
    ),
  ],
);

/**
 * Reusable Invite link for a Workspace (ADR-0052, SIGO-588). At most one link row per Workspace (`workspace_id` PK).
 * Tokens are 32 random bytes stored only as lowercase SHA-256 hex in `token_hash`. Disabling sets `enabled = false`
 * (blocking preview/join immediately while still allowing `Request access` to target the Workspace); re-enabling or
 * resetting rotates `token_hash` so the previous link stops working immediately.
 */
export const workspaceInviteLinks: Table<
  "workspace_invite_links",
  {
    workspaceId: IsPrimaryKey<NotNull<Text<"workspace_id">>>;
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
  "workspace_invite_links",
  {
    workspaceId: text("workspace_id").primaryKey(),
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
    uniqueIndex("workspace_invite_links_token_hash_idx").on(table.tokenHash),
    check("workspace_invite_links_role_check", sql`role in ('member', 'guest')`),
    check("workspace_invite_links_expires_check", sql`expires in ('never', '1d', '7d', '30d')`),
  ],
);

/** Former keys of a Workspace, kept reserved for its Owner so old Task numbers and links keep resolving. */
export const workspaceKeyAliases: Table<
  "workspace_key_aliases",
  {
    workspaceId: NotNull<Text<"workspace_id">>;
    ownerAccountId: NotNull<Text<"owner_account_id">>;
    key: NotNull<Text<"key">>;
    retiredAt: NotNull<Int<"retired_at">>;
  }
> = sqliteTable(
  "workspace_key_aliases",
  {
    workspaceId: text("workspace_id").notNull(),
    ownerAccountId: text("owner_account_id").notNull(),
    key: text("key").notNull(),
    retiredAt: integer("retired_at").notNull(),
  },
  (table) => [
    uniqueIndex("workspace_key_aliases_owner_key_idx").on(table.ownerAccountId, table.key),
    index("workspace_key_aliases_workspace_idx").on(table.workspaceId),
  ],
);

/**
 * Account-scoped informational notifications shown in Inbox `Done` and cleared when read (ADR-0052).
 * `kind` names the event (`invitation_accepted`, `removed_from_workspace`; later tickets add more) and `payload` holds
 * a JSON snapshot so notifications stay readable even after removal or Workspace deletion.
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
 * Who waits for a person in a Workspace, published by its `WorkspaceStore`, which stays the authority
 * (ADR-0112). `mention` is the JSON of the longest wait, null once nobody waits. The row then keeps its
 * `revision`, so that an older write that arrives late changes nothing.
 */
export const workspaceMentionSummaries: Table<
  "workspace_mention_summaries",
  {
    workspaceId: NotNull<Text<"workspace_id">>;
    accountId: NotNull<Text<"account_id">>;
    revision: NotNull<Int<"revision">>;
    mention: Text<"mention">;
  }
> = sqliteTable(
  "workspace_mention_summaries",
  {
    workspaceId: text("workspace_id").notNull(),
    accountId: text("account_id").notNull(),
    revision: integer("revision").notNull(),
    mention: text("mention"),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.accountId] }),
    index("workspace_mention_summaries_account_idx").on(table.accountId),
  ],
);

/**
 * Non-member requests to join a Workspace (ADR-0052, SIGO-589). At most one pending request exists per
 * `(workspace_id, account_id)` at a time (partial unique index), and callers may request at most once per Workspace per 24h.
 * Pending requests are derived directly into Inbox `Needs you` for everyone who may invite, and resolve everywhere
 * once approved, declined, or withdrawn.
 */
export const workspaceAccessRequests: Table<
  "workspace_access_requests",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    workspaceId: NotNull<Text<"workspace_id">>;
    accountId: NotNull<Text<"account_id">>;
    message: Text<"message">;
    status: NotNull<Text<"status">>;
    decidedBy: Text<"decided_by">;
    decidedAt: Int<"decided_at">;
    createdAt: NotNull<Int<"created_at">>;
  }
> = sqliteTable(
  "workspace_access_requests",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    accountId: text("account_id").notNull(),
    message: text("message"),
    status: text("status").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: integer("decided_at"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("workspace_access_requests_workspace_account_pending_idx")
      .on(table.workspaceId, table.accountId)
      .where(sql`status = 'pending'`),
    index("workspace_access_requests_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.createdAt,
    ),
    index("workspace_access_requests_account_workspace_created_idx").on(
      table.accountId,
      table.workspaceId,
      table.createdAt,
    ),
    check(
      "workspace_access_requests_status_check",
      sql`status in ('pending', 'approved', 'declined', 'withdrawn')`,
    ),
  ],
);

/**
 * Ownership transfer requests for a Workspace (ADR-0046, ADR-0052). At most one pending transfer exists per Workspace,
 * enforced by the partial unique index; accepting swaps the two membership rows and `workspaces.owner_account_id` in one
 * D1 batch.
 */
export const workspaceOwnershipTransfers: Table<
  "workspace_ownership_transfers",
  {
    id: IsPrimaryKey<NotNull<Text<"id">>>;
    workspaceId: NotNull<Text<"workspace_id">>;
    fromAccountId: NotNull<Text<"from_account_id">>;
    toAccountId: NotNull<Text<"to_account_id">>;
    status: NotNull<Text<"status">>;
    createdAt: NotNull<Int<"created_at">>;
    respondedAt: Int<"responded_at">;
  }
> = sqliteTable(
  "workspace_ownership_transfers",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    fromAccountId: text("from_account_id").notNull(),
    toAccountId: text("to_account_id").notNull(),
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
    respondedAt: integer("responded_at"),
  },
  (table) => [
    uniqueIndex("workspace_ownership_transfers_workspace_pending_idx")
      .on(table.workspaceId)
      .where(sql`status = 'pending'`),
    index("workspace_ownership_transfers_to_status_idx").on(
      table.toAccountId,
      table.status,
      table.createdAt,
    ),
    index("workspace_ownership_transfers_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.createdAt,
    ),
    check(
      "workspace_ownership_transfers_status_check",
      sql`status in ('pending', 'accepted', 'declined', 'canceled')`,
    ),
  ],
);

/** Durable delivery state for D1 membership actions. The invitation or transfer remains authoritative. */
export const workspaceMembershipAlerts: Table<
  "workspace_membership_alerts",
  {
    id: NotNull<Text<"id">>;
    accountId: NotNull<Text<"account_id">>;
    workspaceId: NotNull<Text<"workspace_id">>;
    kind: NotNull<Text<"kind">>;
    revision: NotNull<Text<"revision">>;
    createdAt: NotNull<Int<"created_at">>;
    due: Int<"due">;
    attempts: HasDefault<NotNull<Int<"attempts">>>;
  }
> = sqliteTable(
  "workspace_membership_alerts",
  {
    id: text("id").notNull(),
    accountId: text("account_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    kind: text("kind").notNull(),
    revision: text("revision").notNull(),
    createdAt: integer("created_at").notNull(),
    due: integer("due"),
    attempts: integer("attempts").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.id, table.accountId] }),
    index("workspace_membership_alerts_workspace_idx").on(table.workspaceId),
    index("workspace_membership_alerts_due_idx").on(table.due),
  ],
);
export type { Int, Text, Table };
