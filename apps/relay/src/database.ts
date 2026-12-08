import { drizzle } from "drizzle-orm/d1";

/**
 * Relay reads the shared D1 database (Environment links, webhook route owners, and the API's public signing keys)
 * but never writes it: `apps/server` owns the schema, its migrations, and every write (ADR-0040).
 */
export function openDatabase(d1: D1Database) {
  return drizzle(d1);
}

export type Database = ReturnType<typeof openDatabase>;
