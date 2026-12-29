import { environmentLinks } from "@sigo/relay/schema";
import type {
  BuildColumns,
  ColumnBuilderBase,
  HasDefault,
  IsPrimaryKey,
  NotNull,
} from "drizzle-orm";
import {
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
  type SQLiteTimestampBuilderInitial,
} from "drizzle-orm/sqlite-core";

// Push gateway tables in the shared D1 database: only push tokens and forward records, never titles, questions, or terminal content.
// Both tables cascade-delete with EnvironmentLink (so the gateway drops tokens once an account is deleted or an environment is unlinked).
// Column names use explicit snake_case; isolatedDeclarations requires explicit export type annotations, which the aliases below keep concise.

type Text<N extends string> = SQLiteTextBuilderInitial<
  N,
  [string, ...string[]],
  number | undefined
>;
type Timestamp<N extends string> = SQLiteTimestampBuilderInitial<N>;
type Table<N extends string, C extends Record<string, ColumnBuilderBase>> = SQLiteTableWithColumns<{
  name: N;
  schema: undefined;
  columns: BuildColumns<N, C, "sqlite">;
  dialect: "sqlite";
}>;

type Flag<N extends string> = HasDefault<NotNull<SQLiteBooleanBuilderInitial<N>>>;

const timestamp = <N extends string>(name: N): Timestamp<N> =>
  integer(name, { mode: "timestamp_ms" });
/** Set by a development build of the app: only it receives anything from a development Environment (ADR-0100). */
const developmentBuild = (): Flag<"development"> =>
  integer("development", { mode: "boolean" }).notNull().default(false);

/** Device push tokens registered by environments to the gateway: one row per (environment, device); deleted by Host daemon when revoked. */
export const pushRegistrations: Table<
  "push_registrations",
  {
    environmentId: NotNull<Text<"environment_id">>;
    device: NotNull<Text<"device">>;
    token: NotNull<Text<"token">>;
    platform: NotNull<Text<"platform">>;
    registeredAt: NotNull<Timestamp<"registered_at">>;
  }
> = sqliteTable(
  "push_registrations",
  {
    environmentId: text("environment_id")
      .notNull()
      .references(() => environmentLinks.environmentId, { onDelete: "cascade" }),
    device: text("device").notNull(),
    token: text("token").notNull(),
    platform: text("platform").notNull(),
    registeredAt: timestamp("registered_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.environmentId, table.device] })],
);

/**
 * Account-scoped mobile push tokens (ADR-0052): registered directly by signed-in mobile devices so accounts
 * without any linked computers still receive Workspace invitation and ownership transfer pushes.
 * Cleaned up by the accounts delete hook (`forgetAccountPushTokens`) on account deletion.
 */
export const accountPushTokens: Table<
  "account_push_tokens",
  {
    accountId: NotNull<Text<"account_id">>;
    device: NotNull<Text<"device">>;
    token: NotNull<Text<"token">>;
    platform: NotNull<Text<"platform">>;
    registeredAt: NotNull<Timestamp<"registered_at">>;
    development: Flag<"development">;
    encryptionKey: NotNull<Text<"encryption_key">>;
    gatewayCredential: Text<"gateway_credential">;
  }
> = sqliteTable(
  "account_push_tokens",
  {
    accountId: text("account_id").notNull(),
    device: text("device").notNull(),
    token: text("token").notNull(),
    platform: text("platform").notNull(),
    registeredAt: timestamp("registered_at").notNull(),
    development: developmentBuild(),
    encryptionKey: text("encryption_key").notNull(),
    gatewayCredential: text("gateway_credential"),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.device] }),
    index("account_push_tokens_token_idx").on(table.token),
  ],
);

/** Accepted Workspace alerts, keyed by the original alert and phone. No message content. */
export const accountPushDeliveries: Table<
  "account_push_deliveries",
  {
    accountId: NotNull<Text<"account_id">>;
    device: NotNull<Text<"device">>;
    alertId: NotNull<Text<"alert_id">>;
    collapseId: NotNull<Text<"collapse_id">>;
    token: NotNull<Text<"token">>;
    acceptedAt: NotNull<Timestamp<"accepted_at">>;
    ticket: Text<"ticket">;
  }
> = sqliteTable(
  "account_push_deliveries",
  {
    accountId: text("account_id").notNull(),
    device: text("device").notNull(),
    alertId: text("alert_id").notNull(),
    collapseId: text("collapse_id").notNull(),
    token: text("token").notNull(),
    acceptedAt: timestamp("accepted_at").notNull(),
    ticket: text("ticket"),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.alertId, table.device] }),
    index("account_push_deliveries_subject_idx").on(table.accountId, table.collapseId),
    index("account_push_deliveries_due_idx").on(table.acceptedAt),
  ],
);

/**
 * Forward records: which forward (environment-supplied ID) went to which device/token and its Expo ticket. Replaying the same ID is rejected;
 * receipt queries only return tickets forwarded by this environment, and invalid-token receipts delete the registration only if it still holds that token.
 * Cleaned up after PUSH_FORWARD_RETENTION_MS.
 */
export const pushForwards: Table<
  "push_forwards",
  {
    environmentId: NotNull<Text<"environment_id">>;
    id: NotNull<Text<"id">>;
    device: NotNull<Text<"device">>;
    token: Text<"token">;
    ticket: Text<"ticket">;
    forwardedAt: NotNull<Timestamp<"forwarded_at">>;
  }
> = sqliteTable(
  "push_forwards",
  {
    environmentId: text("environment_id")
      .notNull()
      .references(() => environmentLinks.environmentId, { onDelete: "cascade" }),
    id: text("id").notNull(),
    device: text("device").notNull(),
    token: text("token"),
    ticket: text("ticket"),
    forwardedAt: timestamp("forwarded_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.environmentId, table.id] }),
    index("push_forwards_ticket_idx").on(table.environmentId, table.ticket),
    index("push_forwards_forwarded_at_idx").on(table.forwardedAt),
  ],
);

type Integer<N extends string> = SQLiteIntegerBuilderInitial<N>;

/**
 * Live Activity: latest reported counts and leading item (JSON sealed per installation ID) per computer. Cascade-deletes with EnvironmentLink;
 * Host daemon deletes its row on stop, and rows unrefreshed past LIVE_ACTIVITY_REPORT_TTL_MS are ignored.
 */
export const liveActivityReports: Table<
  "live_activity_reports",
  {
    environmentId: IsPrimaryKey<NotNull<Text<"environment_id">>>;
    waiting: NotNull<Integer<"waiting">>;
    working: NotNull<Integer<"working">>;
    doneToday: NotNull<Integer<"done_today">>;
    frontSince: Integer<"front_since">;
    frontSealed: Text<"front_sealed">;
    reportedAt: NotNull<Timestamp<"reported_at">>;
  }
> = sqliteTable("live_activity_reports", {
  environmentId: text("environment_id")
    .primaryKey()
    .references(() => environmentLinks.environmentId, { onDelete: "cascade" }),
  waiting: integer("waiting").notNull(),
  working: integer("working").notNull(),
  doneToday: integer("done_today").notNull(),
  frontSince: integer("front_since"),
  frontSealed: text("front_sealed"),
  reportedAt: timestamp("reported_at").notNull(),
});

/**
 * Live Activity installations: one row per phone under an account, storing push-to-start token, active Live Activity update token,
 * and gateway decision state (last sent content-state, seen leading item, zeroing start time).
 * Cleaned up by the accounts delete hook when an account is deleted (notifications does not depend on accounts tables).
 * Phones on a self-hosted service have no official account: `accountId` is null and counts come from its push credential reports (SIGO-83),
 * deleted alongside the push installation.
 */
export const liveActivityInstallations: Table<
  "live_activity_installations",
  {
    installation: IsPrimaryKey<NotNull<Text<"installation">>>;
    accountId: Text<"account_id">;
    apnsEnvironment: NotNull<Text<"apns_environment">>;
    startToken: Text<"start_token">;
    activityToken: Text<"activity_token">;
    startedAt: Timestamp<"started_at">;
    sentState: Text<"sent_state">;
    frontSeen: Text<"front_seen">;
    waitingSeen: NotNull<Integer<"waiting_seen">>;
    zeroSince: Timestamp<"zero_since">;
    updatedAt: NotNull<Timestamp<"updated_at">>;
    development: Flag<"development">;
  }
> = sqliteTable(
  "live_activity_installations",
  {
    installation: text("installation").primaryKey(),
    accountId: text("account_id"),
    apnsEnvironment: text("apns_environment").notNull(),
    startToken: text("start_token"),
    activityToken: text("activity_token"),
    startedAt: timestamp("started_at"),
    sentState: text("sent_state"),
    frontSeen: text("front_seen"),
    waitingSeen: integer("waiting_seen").notNull(),
    zeroSince: timestamp("zero_since"),
    updatedAt: timestamp("updated_at").notNull(),
    development: developmentBuild(),
  },
  (table) => [index("live_activity_installations_account_id_idx").on(table.accountId)],
);

// ---- Self-hosted services via the official gateway (SIGO-83): these tables are only used by the official gateway. ----

/** A push installation of the official app: installation ID and SHA-256 of the installation secret. Deleted on app sign-out, invalidating its credentials. */
export const pushInstallations: Table<
  "push_installations",
  {
    installation: IsPrimaryKey<NotNull<Text<"installation">>>;
    secretHash: NotNull<Text<"secret_hash">>;
    createdAt: NotNull<Timestamp<"created_at">>;
  }
> = sqliteTable("push_installations", {
  installation: text("installation").primaryKey(),
  secretHash: text("secret_hash").notNull(),
  createdAt: timestamp("created_at").notNull(),
});

/**
 * Push credentials: one row per (App installation x environment), keyed by the phone's push registration ID for that computer.
 * Stores only the credential SHA-256, push token, and rate-limit window; cascade-deletes with installation and is deleted by Host daemon when the computer revokes the device.
 */
export const pushCredentials: Table<
  "push_credentials",
  {
    registration: IsPrimaryKey<NotNull<Text<"registration">>>;
    installation: NotNull<Text<"installation">>;
    secretHash: NotNull<Text<"secret_hash">>;
    token: NotNull<Text<"token">>;
    platform: NotNull<Text<"platform">>;
    issuedAt: NotNull<Timestamp<"issued_at">>;
    windowStart: NotNull<Integer<"window_start">>;
    windowCount: NotNull<Integer<"window_count">>;
  }
> = sqliteTable(
  "push_credentials",
  {
    registration: text("registration").primaryKey(),
    installation: text("installation")
      .notNull()
      .references(() => pushInstallations.installation, { onDelete: "cascade" }),
    secretHash: text("secret_hash").notNull(),
    token: text("token").notNull(),
    platform: text("platform").notNull(),
    issuedAt: timestamp("issued_at").notNull(),
    windowStart: integer("window_start").notNull(),
    windowCount: integer("window_count").notNull(),
  },
  (table) => [
    uniqueIndex("push_credentials_secret_hash_idx").on(table.secretHash),
    index("push_credentials_installation_idx").on(table.installation),
  ],
);

/** Credential-based forward records: same semantics as push_forwards, scoped by credential (registration ID) and deleted with it. */
export const pushCredentialForwards: Table<
  "push_credential_forwards",
  {
    registration: NotNull<Text<"registration">>;
    id: NotNull<Text<"id">>;
    token: Text<"token">;
    ticket: Text<"ticket">;
    forwardedAt: NotNull<Timestamp<"forwarded_at">>;
  }
> = sqliteTable(
  "push_credential_forwards",
  {
    registration: text("registration")
      .notNull()
      .references(() => pushCredentials.registration, { onDelete: "cascade" }),
    id: text("id").notNull(),
    token: text("token"),
    ticket: text("ticket"),
    forwardedAt: timestamp("forwarded_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.registration, table.id] }),
    index("push_credential_forwards_ticket_idx").on(table.registration, table.ticket),
    index("push_credential_forwards_forwarded_at_idx").on(table.forwardedAt),
  ],
);

/** Credential-based Live Activity reports: same semantics as live_activity_reports, one row per credential (one computer to one phone). */
export const pushCredentialReports: Table<
  "push_credential_reports",
  {
    registration: IsPrimaryKey<NotNull<Text<"registration">>>;
    waiting: NotNull<Integer<"waiting">>;
    working: NotNull<Integer<"working">>;
    doneToday: NotNull<Integer<"done_today">>;
    frontSince: Integer<"front_since">;
    frontSealed: Text<"front_sealed">;
    reportedAt: NotNull<Timestamp<"reported_at">>;
  }
> = sqliteTable("push_credential_reports", {
  registration: text("registration")
    .primaryKey()
    .references(() => pushCredentials.registration, { onDelete: "cascade" }),
  waiting: integer("waiting").notNull(),
  working: integer("working").notNull(),
  doneToday: integer("done_today").notNull(),
  frontSince: integer("front_since"),
  frontSealed: text("front_sealed"),
  reportedAt: timestamp("reported_at").notNull(),
});
