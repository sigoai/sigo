import { sql, type SQL } from "drizzle-orm";
import {
  index,
  integer,
  SQLiteColumn,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteTableWithColumns,
} from "drizzle-orm/sqlite-core";

// Column names use explicit snake_case so neither runtime nor drizzle-kit depends on casing configuration.
export const environmentLinks: SQLiteTableWithColumns<{
  name: "environment_links";
  schema: undefined;
  columns: {
    environmentId: SQLiteColumn<
      {
        name: "environment_id";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: true;
        hasDefault: false;
        isPrimaryKey: true;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    accountId: SQLiteColumn<
      {
        name: "account_id";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: true;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    publicKey: SQLiteColumn<
      {
        name: "public_key";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: true;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    name: SQLiteColumn<
      {
        name: "name";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: false;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    defaultName: SQLiteColumn<
      {
        name: "default_name";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: false;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    userName: SQLiteColumn<
      {
        name: "user_name";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: false;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    channelKeyCertificate: SQLiteColumn<
      {
        name: "channel_key_certificate";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: false;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    generation: SQLiteColumn<
      {
        name: "generation";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: false;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    originKind: SQLiteColumn<
      {
        name: "origin_kind";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: false;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    hostKey: SQLiteColumn<
      {
        name: "host_key";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: false;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    originLabel: SQLiteColumn<
      {
        name: "origin_label";
        tableName: "environment_links";
        dataType: "string";
        columnType: "SQLiteText";
        data: string;
        driverParam: string;
        notNull: false;
        hasDefault: false;
        isPrimaryKey: false;
        isAutoincrement: false;
        hasRuntimeDefault: false;
        enumValues: [string, ...string[]];
        baseColumn: never;
        identity: undefined;
        generated: undefined;
      },
      {},
      {
        length: number | undefined;
      }
    >;
    originConflict: SQLiteColumn<{
      name: "origin_conflict";
      tableName: "environment_links";
      dataType: "boolean";
      columnType: "SQLiteBoolean";
      data: boolean;
      driverParam: number;
      notNull: true;
      hasDefault: true;
      isPrimaryKey: false;
      isAutoincrement: false;
      hasRuntimeDefault: false;
      enumValues: undefined;
      baseColumn: never;
      identity: undefined;
      generated: undefined;
    }>;
    unlinking: SQLiteColumn<{
      name: "unlinking";
      tableName: "environment_links";
      dataType: "boolean";
      columnType: "SQLiteBoolean";
      data: boolean;
      driverParam: number;
      notNull: true;
      hasDefault: true;
      isPrimaryKey: false;
      isAutoincrement: false;
      hasRuntimeDefault: false;
      enumValues: undefined;
      baseColumn: never;
      identity: undefined;
      generated: undefined;
    }>;
    linkedAt: SQLiteColumn<{
      name: "linked_at";
      tableName: "environment_links";
      dataType: "date";
      columnType: "SQLiteTimestamp";
      data: Date;
      driverParam: number;
      notNull: true;
      hasDefault: false;
      isPrimaryKey: false;
      isAutoincrement: false;
      hasRuntimeDefault: false;
      enumValues: undefined;
      baseColumn: never;
      identity: undefined;
      generated: undefined;
    }>;
  };
  dialect: "sqlite";
}> = sqliteTable(
  "environment_links",
  {
    environmentId: text("environment_id").primaryKey(),
    // Add foreign key once the accounts context lands; store account identifier text for now.
    accountId: text("account_id").notNull(),
    publicKey: text("public_key").notNull(),
    // Name shown in the computer list, unique in the account and including its number (environment-names.ts); older rows may be null.
    name: text("name"),
    // What the daemon reported last; null in a row from before the names were separate.
    defaultName: text("default_name"),
    // What the user chose, without a number; null while the computer keeps its default name.
    userName: text("user_name"),
    linkedAt: integer("linked_at", { mode: "timestamp_ms" }).notNull(),
    generation: text("generation"),
    unlinking: integer("unlinking", { mode: "boolean" }).notNull().default(false),
    channelKeyCertificate: text("channel_key_certificate"),
    // EnvironmentOrigin (ADR-0100), read and written only as a whole; all null until a link from before origins reports one.
    originKind: text("origin_kind"),
    hostKey: text("host_key"),
    originLabel: text("origin_label"),
    // Another link holds this host key (and label) and both computers run, so a person has to choose.
    originConflict: integer("origin_conflict", { mode: "boolean" }).notNull().default(false),
  },
  (table) => [
    index("environment_links_account_id_idx").on(table.accountId),
    // One link per computer in an Account. A link that is being removed has already given up its place.
    uniqueIndex("environment_links_installed_unique")
      .on(table.accountId, table.hostKey)
      .where(sql`origin_kind = 'installed' and not origin_conflict and not unlinking`),
    uniqueIndex("environment_links_development_unique")
      .on(table.accountId, table.hostKey, table.originLabel)
      .where(sql`origin_kind = 'development' and not origin_conflict and not unlinking`),
  ],
);

// Rows created before generation was introduced use the original persisted link timestamp.
export const linkGeneration: SQL<string> = sql<string>`coalesce(${environmentLinks.generation}, 'legacy-' || ${environmentLinks.linkedAt})`;
