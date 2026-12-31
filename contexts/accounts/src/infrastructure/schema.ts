import { sql } from "drizzle-orm";
import type {
  BuildColumns,
  ColumnBuilderBase,
  HasDefault,
  IsPrimaryKey,
  NotNull,
} from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteBooleanBuilderInitial,
  type SQLiteIntegerBuilderInitial,
  type SQLiteTableWithColumns,
  type SQLiteTextBuilderInitial,
  type SQLiteTimestampBuilderInitial,
} from "drizzle-orm/sqlite-core";

// Tables owned by the accounts context in the shared D1 database. Accessed by better-auth via drizzleAdapter; see auth.ts for model-to-table mapping.
// Table names follow domain terminology: better-auth's user is Account, session is AccountSession, and account is a third-party sign-in identity.
// Column names are explicitly snake_case; isolatedDeclarations requires explicit type annotations on exports, so these aliases keep them concise.

export type Text<N extends string> = SQLiteTextBuilderInitial<
  N,
  [string, ...string[]],
  number | undefined
>;
export type Id = IsPrimaryKey<NotNull<Text<"id">>>;
type Timestamp<N extends string> = SQLiteTimestampBuilderInitial<N>;
export type Table<
  N extends string,
  C extends Record<string, ColumnBuilderBase>,
> = SQLiteTableWithColumns<{
  name: N;
  schema: undefined;
  columns: BuildColumns<N, C, "sqlite">;
  dialect: "sqlite";
}>;

const timestamp = <N extends string>(name: N): Timestamp<N> =>
  integer(name, { mode: "timestamp_ms" });

export const accounts: Table<
  "accounts",
  {
    id: Id;
    name: NotNull<Text<"name">>;
    email: NotNull<Text<"email">>;
    emailVerified: NotNull<SQLiteBooleanBuilderInitial<"email_verified">>;
    image: Text<"image">;
    deleting: HasDefault<NotNull<SQLiteBooleanBuilderInitial<"deleting">>>;
    createdAt: NotNull<Timestamp<"created_at">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull(),
  image: text("image"),
  deleting: integer("deleting", { mode: "boolean" }).notNull().default(false),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});

export const accountSessions: Table<
  "account_sessions",
  {
    id: Id;
    accountId: NotNull<Text<"account_id">>;
    token: NotNull<Text<"token">>;
    expiresAt: NotNull<Timestamp<"expires_at">>;
    ipAddress: Text<"ip_address">;
    userAgent: Text<"user_agent">;
    appSession: HasDefault<NotNull<SQLiteBooleanBuilderInitial<"app_session">>>;
    createdAt: NotNull<Timestamp<"created_at">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "account_sessions",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    appSession: integer("app_session", { mode: "boolean" }).notNull().default(false),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [index("account_sessions_account_id_idx").on(table.accountId)],
);

/** Third-party sign-in identity linked to an account (GitHub, Google, Apple). Called `account` by better-auth. */
export const accountIdentities: Table<
  "account_identities",
  {
    id: Id;
    ownerAccountId: NotNull<Text<"account_id">>;
    providerId: NotNull<Text<"provider_id">>;
    providerAccountId: NotNull<Text<"provider_account_id">>;
    accessToken: Text<"access_token">;
    refreshToken: Text<"refresh_token">;
    idToken: Text<"id_token">;
    accessTokenExpiresAt: Timestamp<"access_token_expires_at">;
    refreshTokenExpiresAt: Timestamp<"refresh_token_expires_at">;
    scope: Text<"scope">;
    password: Text<"password">;
    createdAt: NotNull<Timestamp<"created_at">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "account_identities",
  {
    id: text("id").primaryKey(),
    // JS property cannot be named accountId: better-auth's identity model has its own field with that name (third-party id), which would collide in mapping.
    ownerAccountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    // Required column for better-auth; Sigo does not support password sign-in, so this is always null.
    password: text("password"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    index("account_identities_account_id_idx").on(table.ownerAccountId),
    // Each third-party identity can only be linked to a single account.
    uniqueIndex("account_identities_provider_idx").on(table.providerId, table.providerAccountId),
  ],
);

/** Short-lived credentials such as OAuth state and one-time handoff tokens. */
export const authVerifications: Table<
  "auth_verifications",
  {
    id: Id;
    identifier: NotNull<Text<"identifier">>;
    value: NotNull<Text<"value">>;
    expiresAt: NotNull<Timestamp<"expires_at">>;
    createdAt: NotNull<Timestamp<"created_at">>;
    updatedAt: NotNull<Timestamp<"updated_at">>;
  }
> = sqliteTable(
  "auth_verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [index("auth_verifications_identifier_idx").on(table.identifier)],
);

/** Signing keys (JWKS) for account JWTs. Private keys are encrypted by better-auth using the service secret. */
export const signingKeys: Table<
  "signing_keys",
  {
    id: Id;
    publicKey: NotNull<Text<"public_key">>;
    privateKey: NotNull<Text<"private_key">>;
    alg: Text<"alg">;
    crv: Text<"crv">;
    createdAt: NotNull<Timestamp<"created_at">>;
    expiresAt: Timestamp<"expires_at">;
  }
> = sqliteTable("signing_keys", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  alg: text("alg"),
  crv: text("crv"),
  createdAt: timestamp("created_at").notNull(),
  expiresAt: timestamp("expires_at"),
});

/** Rate-limit counters; keys include cf-connecting-ip and path. */
export const rateLimits: Table<
  "rate_limits",
  {
    id: Id;
    key: NotNull<Text<"key">>;
    count: NotNull<SQLiteIntegerBuilderInitial<"count">>;
    lastRequest: NotNull<SQLiteIntegerBuilderInitial<"last_request">>;
  }
> = sqliteTable("rate_limits", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: integer("last_request").notNull(),
});

/** Device codes for `sigo login` (RFC 8628, DeviceAuthorization). Called `deviceCode` by better-auth. */
export const deviceAuthorizations: Table<
  "device_authorizations",
  {
    id: Id;
    deviceCode: NotNull<Text<"device_code">>;
    userCode: NotNull<Text<"user_code">>;
    accountId: Text<"account_id">;
    expiresAt: NotNull<Timestamp<"expires_at">>;
    status: NotNull<Text<"status">>;
    lastPolledAt: Timestamp<"last_polled_at">;
    pollingInterval: SQLiteIntegerBuilderInitial<"polling_interval">;
    clientId: Text<"client_id">;
    scope: Text<"scope">;
  }
> = sqliteTable("device_authorizations", {
  id: text("id").primaryKey(),
  deviceCode: text("device_code").notNull().unique(),
  userCode: text("user_code").notNull().unique(),
  // Account that claimed the short code on the Web confirmation page; null before confirmation.
  accountId: text("account_id").references(() => accounts.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at").notNull(),
  status: text("status").notNull(),
  lastPolledAt: timestamp("last_polled_at"),
  pollingInterval: integer("polling_interval"),
  clientId: text("client_id"),
  scope: text("scope"),
});

/**
 * Personal access tokens (ADR-0050): account credentials for scripts, CI, and the CLI. Only the SHA-256 `token_hash` is stored;
 * revocation deletes the row, expired rows stay listed until deleted, and rows cascade with the account.
 */
export const personalAccessTokens: Table<
  "personal_access_tokens",
  {
    id: Id;
    accountId: NotNull<Text<"account_id">>;
    name: NotNull<Text<"name">>;
    tokenHash: NotNull<Text<"token_hash">>;
    displayPrefix: NotNull<Text<"display_prefix">>;
    expiresAt: Timestamp<"expires_at">;
    lastUsedAt: Timestamp<"last_used_at">;
    createdAt: NotNull<Timestamp<"created_at">>;
  }
> = sqliteTable(
  "personal_access_tokens",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    displayPrefix: text("display_prefix").notNull(),
    // Null means No expiry.
    expiresAt: timestamp("expires_at"),
    lastUsedAt: timestamp("last_used_at"),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [index("personal_access_tokens_account_id_idx").on(table.accountId)],
);

type DesktopSignInRequestColumns = {
  id: Id;
  serviceOrigin: NotNull<Text<"service_origin">>;
  challenge: NotNull<Text<"challenge">>;
  computer: Text<"computer">;
  expiresAt: NotNull<Timestamp<"expires_at">>;
  state: HasDefault<NotNull<Text<"state">>>;
  accountId: Text<"account_id">;
  pendingToken: Text<"pending_token">;
  completedAt: Timestamp<"completed_at">;
};

export const desktopSignInRequests: Table<"desktop_sign_in_requests", DesktopSignInRequestColumns> =
  sqliteTable(
    "desktop_sign_in_requests",
    {
      id: text("id").primaryKey(),
      serviceOrigin: text("service_origin").notNull(),
      challenge: text("challenge").notNull(),
      computer: text("computer"),
      expiresAt: timestamp("expires_at").notNull(),
      state: text("state").notNull().default("waiting"),
      accountId: text("account_id").references(() => accounts.id, { onDelete: "cascade" }),
      pendingToken: text("pending_token").unique(),
      completedAt: timestamp("completed_at"),
    },
    (table) => [
      index("desktop_sign_in_requests_expiry_idx").on(table.expiresAt),
      check(
        "desktop_sign_in_requests_state",
        sql`${table.state} IN ('waiting', 'approved', 'complete', 'canceled')`,
      ),
      check(
        "desktop_sign_in_requests_completion",
        sql`(${table.state} = 'complete') = (${table.completedAt} IS NOT NULL)`,
      ),
      check(
        "desktop_sign_in_requests_account",
        sql`(${table.state} IN ('approved', 'complete')) = (${table.accountId} IS NOT NULL)`,
      ),
      check(
        "desktop_sign_in_requests_pending_token",
        sql`${table.pendingToken} IS NULL OR ${table.state} = 'approved'`,
      ),
    ],
  );
