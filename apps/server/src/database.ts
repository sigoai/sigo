import { drizzle } from "drizzle-orm/d1";

import * as schema from "./schema.ts";

/** Opened per request inside the Worker via the binding; D1 is a binding with no cross-request connections. */
export function openDatabase(d1: D1Database) {
  return drizzle(d1, { schema });
}

export type Database = ReturnType<typeof openDatabase>;
