---
status: accepted
---

# Contract-First oRPC for Workspace APIs

Date: 2026-12-09. Workspace APIs in `apps/server` are defined as an oRPC contract in `contexts/workspaces/contract` (Zod schemas, typed errors, REST-style routes under `/v1/workspaces`), implemented in `contexts/workspaces/server`, served by oRPC's `OpenAPIHandler`, and consumed by clients through `@orpc/tanstack-query` in `contexts/workspaces/headless`. Workspaces, and later Tasks, Documents, and Designs, are CRUD-heavy domains shared by Web, Desktop, and Mobile, so end-to-end types and generated React Query bindings remove the hand-written path parsers, fetch wrappers, and query keys that every existing context repeats.

## Considered Options

- **Existing pattern** (path readers exported from `/contract`, `if` dispatch in `api.ts`, hand-written fetch plus React Query): no new dependency, but no shared request/response typing and much boilerplate per endpoint.
- **Hono with `@hono/zod-validator`**: better routing, but client types still need a separate RPC layer.
- **tRPC**: strong typing, but non-REST URLs and no first-class contract-first package or OpenAPI output.

## Consequences

- Existing endpoints keep their current pattern; this ADR does not require migrating them. Workspaces is the trial context; extending oRPC to other contexts needs its own decision after Workspaces ships.
- Non-members receive `NOT_FOUND` for any Workspace, so existence is never disclosed.
- The OpenAPI description is generated at runtime from the contract (`OpenAPIGenerator` from `@orpc/openapi` with the `@orpc/zod` converter) and served as `GET /v1/workspaces/openapi.json`. Like every Workspace route it needs an Account session and shares the Workspace rate limit and CORS policy. It is never checked in, so it cannot drift from the routes.
