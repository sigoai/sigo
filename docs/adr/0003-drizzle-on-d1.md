---
status: accepted
---

# Unified Cloud Persistence with Drizzle and D1

Cloud-side contexts (`accounts`, `relay`, and `notifications`) share a single D1 database (`sigo`). Schemas and migrations are managed exclusively with Drizzle—including better-auth via `drizzleAdapter`, rather than better-auth's built-in Kysely D1 dialect and `getMigrations`. This gives the database one schema language, one migration history, and one drift check. Self-hosted deployments follow the exact same Wrangler migration path without exposing a privileged migration endpoint in the Worker.

## Decision

- **Tables owned by each context**: each context defines its tables in `src/infrastructure/schema.ts` and publishes them through its `./schema` export. `apps/server/src/schema.ts` aggregates all tables and is used both at runtime and by `drizzle-kit` when generating migrations. Column names are explicitly written in `snake_case` without relying on implicit casing transforms.
- **Migrations**: `drizzle-kit generate` writes SQL files to `apps/server/migrations/` (the single migration directory for the database, owned by the API Worker per [ADR-0040](./0040-separate-api-and-relay-origins.md)). Local dev, tests, production, and self-host deployments all apply migrations via `wrangler d1 migrations apply`. `pnpm db:check` runs inside `pnpm check`, re-running `drizzle-kit generate` against a copy of committed migrations and failing on any diff.
- **Atomicity**: D1 does not support interactive transactions. Multi-row invariants must be expressed either as a single conditional SQL statement or inside one `db.batch` call (which executes as an implicit transaction on D1)—never as read-then-write in JavaScript.
- **Deployment shape**: `wrangler.jsonc` specifies only `binding` and `database_name` (never committing `database_id`), so Wrangler provisions the database automatically on first deploy. Durable Objects no longer persist relational data and manage only live connections and tunnels.
- **Testing**: Miniflare starts a fresh D1 instance, applies committed migrations in filename order, and tests real SQL without mocking the database.

## Considered options

- **better-auth built-in Kysely D1 dialect + `getMigrations`** (as originally sketched in ADR-0002): keeps better-auth's multi-step writes atomic via D1 `batch()`, but requires a privileged Worker migration endpoint and covers only better-auth tables, forcing a second schema source and migration history for Sigo's tables. Rejected.
- **`drizzle-kit migrate` over `d1-http`**: requires a Cloudflare API token unavailable to one-click self-host Deploy flows. Rejected.
- **One D1 database per context**: maximizes isolation, but breaks single-statement cross-context invariants such as quota enforcement during link creation and multiplies databases for self-hosters. Rejected.

## Consequences

- `drizzleAdapter` on D1 must disable `transaction`, so better-auth's multi-step writes (e.g., creating `user` and `account` on sign-up) are not atomic and a mid-flight failure can leave orphan rows. Sigo's own invariants do not rely on atomicity of those writes, and failure paths are verified during `accounts` implementation.
- Migrations are forward-only; column drops and renames must be split across two releases (see the `deploy` skill).
- Read replicas and D1 Sessions API remain disabled; all queries target the primary database.
