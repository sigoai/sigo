import { defineConfig } from "drizzle-kit";

// Used only to generate SQL; applying migrations is handled by `wrangler d1 migrations apply` across local and self-hosted deployments.
// SIGO_MIGRATIONS_OUT is used only by db:check to detect schema drift in a temporary directory.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/schema.ts",
  out: process.env.SIGO_MIGRATIONS_OUT ?? "./migrations",
});
