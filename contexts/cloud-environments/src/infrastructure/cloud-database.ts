import type { DrizzleD1Database } from "drizzle-orm/d1";

export type CloudEnvironmentsDatabase = DrizzleD1Database<Record<string, unknown>>;
