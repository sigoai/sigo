---
status: accepted
---

# Separate API and Relay Origins

> Relay admission now authenticates a Host registration for the current Environment link and pairs bounded data carriers for the Secure channel. The API and Relay origin split remains in force. See [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md).

> Clarified 2026-12-11 by [ADR-0059](./0059-local-first-workspace-sync.md) and [ADR-0060](./0060-yjs-collaborative-rich-text-in-room-objects.md): "every WebSocket URL is built from `relay`" covers environment transport only. Workspace content sync and collaboration rooms are API-origin WebSockets served by `sigo-server`, which owns Workspace data.

Date: 2026-12-07. This replaces the "one public origin" rule in [ADR-0036](./0036-personal-workspace-entitlement-and-service-split.md) and the single-Worker deployment in [ADR-0002](./0002-accounts-and-relay-replace-invites.md) item 1. The ownership split between `apps/server` and `apps/relay` in ADR-0036 stays; this ADR moves the public entry and redraws the line by traffic type.

## Context

ADR-0036 split the official backend into two Workers but kept one public origin. Relay became the gateway: every request entered `sigo-relay`, and Relay forwarded Account traffic to `sigo-server` over a private service binding. That made the hot transport path also carry sign-in, session lookup, billing, push, and webhook traffic. A Relay incident took sign-in down with it, and the proxied Live Preview content was served from the same origin as Account endpoints. The official split had not shipped to production, so the public contract could still change without a migration.

## Decision

A Sigo Service has two roles with their own public origins in the official deployment:

| Role                    | Official origin         | Worker        | Owns                                                                                                                                                                                                                                                                          |
| ----------------------- | ----------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **API** (control plane) | `https://api.sigo.sh`   | `sigo-server` | `/.well-known/sigo`, `/api/auth/*`, Web and Desktop sign-in and handoff, device codes, Accounts, Environment links and quota, BootstrapGrants, Cloud environments, plans and usage, Bot snapshots, webhook routes, ingress and mailboxes, push gateway, Live Activities, cron |
| **Relay** (data plane)  | `https://relay.sigo.sh` | `sigo-relay`  | Companion, browser, and tunnel WebSockets under `/v1/environments/:id/*`, the Live Preview proxy, and the `EnvironmentRelay` Durable Objects                                                                                                                                  |
| **Web** (static client) | `https://sigo.sh`       | `sigo-web`    | Static home page and workbench                                                                                                                                                                                                                                                |

1. **The API origin is the Service identity.** It is the URL users enter, the JWT issuer (`SIGO_SERVICE_ORIGIN`), the OAuth callback host, and the JWKS host. Clients still store only this origin.
2. **Clients discover Relay.** `/.well-known/sigo` gains a required `relay` URL and its metadata version becomes 2. Every WebSocket and Live Preview URL is built from `relay`; every HTTP API call uses the API origin. Clients do not derive one origin from the other.
3. **Relay is admission and transport only.** Relay verifies Account JWTs locally against the API's published signing keys, which it reads together with Environment link ownership from the shared D1 database, and never writes Account state or serves Account routes. It exposes a private `RelayControl` entrypoint that the API calls for live status, link disconnects, and Account cleanup.
4. **The API never proxies transport and Relay never proxies the API.** No public request crosses between the two Workers. The only cross-Worker call is private RPC from the API to `RelayControl`. Relay reads the public signing keys from D1 instead of calling the API, so the Workers have no mutual binding, Relay deploys first, and admission keeps working while the API is down.
5. **Live Preview stays on the Relay origin.** Proxied, untrusted preview content is isolated from the origin that holds Account endpoints, in addition to the existing `CSP: sandbox`.
6. **Self-hosting stays one Worker and one URL.** The self-host bundle composes both handlers in one Worker. Its discovery document sets `relay` to its own origin, so a self-hoster still deploys once and enters one address. The bundle carries no domains.
7. **Data stays shared and owned.** Both official Workers bind the same D1 database. Migrations live with `apps/server`, which owns Account, link, Cloud, push, and webhook writes. Relay owns its Durable Objects. `CloudEnvironmentDO` and the R2 bucket move to `sigo-server`.
8. **No compatibility path.** Clients without `relay` support, the `ACCOUNTS` forwarding binding, the `split` Wrangler environment, and the combined-mode branches in Relay are removed. Production had not shipped the split, so the official D1 data is migrated in place and no client contract is kept for metadata version 1.

## Consequences

- Sign-in, billing, and push keep working during a Relay incident, and Relay deploys cannot break Account flows. Each Worker has its own rollback.
- CORS splits in two: the API allows the Web origin for HTTP calls, and Relay checks the WebSocket `Origin` against the same Web origin.
- Companion, Web, Desktop, and Mobile read `relay` from discovery before they connect, and cache it with the Service they are signed in to.
- Deployment config declares per-environment custom domains (`production`, `staging`) in each Worker's `wrangler.jsonc`. The self-host packer strips those environments.
- This supersedes the service split cutover runbook, which has been removed: there is no live combined-to-split switch to rehearse.

## Official Web entry (2026-12-29)

The official build serves static HTML on the existing Web origin. Moving the workbench would strand origin-bound device keys and change sign-in and device links (P4). Self-hosted and Desktop builds keep their own shells.

Only a bare root on production or staging, including the home page's own section anchors, can show the home page. Queries, handoff fragments, other paths and the Desktop bridge select the workbench. The HTML contains the home copy and social metadata. With scripting enabled it stays hidden until a small entry module checks for the official Service's stored Account token. Without scripting, the default desktop copy and phone links remain readable.

A token is a routing hint, never proof of a session. Its presence starts the existing workbench without painting the home page (P1). Only the Account client checks the API, clears an expired credential and sends the visitor to sign-in. There is no second redirect back to the home page. The prerendered shell is inert inside templates until selected, so visitors without a token download neither workbench modules nor terminal Wasm. Its external scripts retain their CSP and run in parser order with the module last.
