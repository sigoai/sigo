import { type NotNull } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  type SQLiteIntegerBuilderInitial,
} from "drizzle-orm/sqlite-core";

import { accounts, type Id, type Table, type Text } from "./schema.ts";

type App = {
  region: NotNull<Text<"region">>;
  appId: NotNull<Text<"app_id">>;
  secret: NotNull<Text<"encrypted_secret">>;
};

export const larkApps: Table<
  "lark_apps",
  App & {
    id: Id;
    tenantKey: NotNull<Text<"tenant_key">>;
    company: NotNull<Text<"company">>;
  }
> = sqliteTable("lark_apps", {
  id: text("id").primaryKey(),
  region: text("region").notNull(),
  appId: text("app_id").notNull(),
  secret: text("encrypted_secret").notNull(),
  tenantKey: text("tenant_key").notNull(),
  company: text("company").notNull(),
});

export const larkIdentities: Table<
  "lark_identities",
  {
    region: NotNull<Text<"region">>;
    appId: NotNull<Text<"app_id">>;
    openId: NotNull<Text<"open_id">>;
    accountId: NotNull<Text<"account_id">>;
    tenantKey: Text<"tenant_key">;
  }
> = sqliteTable(
  "lark_identities",
  {
    region: text("region").notNull(),
    appId: text("app_id").notNull(),
    openId: text("open_id").notNull(),
    tenantKey: text("tenant_key"),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.region, t.appId, t.openId] }),
    index("lark_identity_account_idx").on(t.accountId),
  ],
);

export const larkAttempts: Table<
  "lark_attempts",
  App & {
    id: Id;
    owner: Text<"owner">;
    connection: Text<"connection">;
    webProof: Text<"web_proof">;
    pending: Text<"pending_hash">;
    target: NotNull<Text<"target">>;
    client: NotNull<Text<"client">>;
    intent: NotNull<Text<"intent">>;
    expiresAt: NotNull<SQLiteIntegerBuilderInitial<"expires_at">>;
    launch: Text<"launch_hash">;
    state: Text<"state_hash">;
    browser: Text<"browser_hash">;
    verifier: Text<"encrypted_verifier">;
    failure: Text<"failure">;
    tenantKey: Text<"tenant_key">;
    openId: Text<"open_id">;
    company: Text<"company">;
    name: Text<"name">;
  }
> = sqliteTable(
  "lark_attempts",
  {
    id: text("id").primaryKey(),
    owner: text("owner").references(() => accounts.id, { onDelete: "cascade" }),
    connection: text("connection"),
    webProof: text("web_proof"),
    pending: text("pending_hash").unique(),
    target: text("target").notNull(),
    client: text("client").notNull(),
    intent: text("intent").notNull(),
    region: text("region").notNull(),
    appId: text("app_id").notNull(),
    secret: text("encrypted_secret").notNull(),
    expiresAt: integer("expires_at").notNull(),
    launch: text("launch_hash").unique(),
    state: text("state_hash").unique(),
    browser: text("browser_hash"),
    verifier: text("encrypted_verifier"),
    failure: text("failure"),
    tenantKey: text("tenant_key"),
    openId: text("open_id"),
    company: text("company"),
    name: text("name"),
  },
  (t) => [index("lark_attempt_expiry_idx").on(t.expiresAt)],
);
