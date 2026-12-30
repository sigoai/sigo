import type { BuildColumns, ColumnBuilderBase } from "drizzle-orm";
import type {
  SQLiteIntegerBuilderInitial,
  SQLiteTableWithColumns,
  SQLiteTextBuilderInitial as TextBuilder,
} from "drizzle-orm/sqlite-core";

export type Text<N extends string> = TextBuilder<N, [string, ...string[]], number | undefined>;
export type Int<N extends string> = SQLiteIntegerBuilderInitial<N>;
export type Table<
  N extends string,
  C extends Record<string, ColumnBuilderBase>,
> = SQLiteTableWithColumns<{
  name: N;
  schema: undefined;
  columns: BuildColumns<N, C, "sqlite">;
  dialect: "sqlite";
}>;
