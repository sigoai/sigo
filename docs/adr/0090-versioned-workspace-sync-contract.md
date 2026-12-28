---
status: accepted
---

# Workspace Sync Contract Is Versioned and Mismatched Clients Are Stopped at the Handshake

Date: 2026-12-19. Decided by the agent on delegation from the owner under the brief "no legacy constraints, no technical debt, large changes are fine, follow best practice". Builds on [ADR-0059](./0059-local-first-workspace-sync.md) and [ADR-0041](./0041-ci-tiers-and-trunk-promotion.md). Amends the rollout consequence of [ADR-0089](./0089-manual-order-separate-from-sub-task-order.md).

ADR-0089 renamed the Task `sortKey` field to `subTaskOrderKey` and added a required `manualOrderKey`, with no alias. The Service shipped that change while Sigo Desktop 0.1.24 was still installed. The desktop replica's `taskRowSchema` still required `sortKey`, so every Task row from the Service failed validation. The sync collection skipped each failing row without reporting it, so the Task list showed "No Tasks in Sigo yet" even though the Service held the Tasks, including one created seconds earlier on the same device.

Four gaps combined:

1. The protocol never states a contract version. `sigo-workspace-sync.v1` has not changed since sync shipped, so a client and the Service cannot tell that they disagree.
2. Clients drop rows that fail validation without saying so (`sync-collection-facade.ts`, `sync-collections.ts`), so a contract mismatch looks like missing data.
3. Replicas upgrade cached data on the client (`replica-upgrade.ts`: `upgradeCachedWorkspaceRow`, `upgradeCachedWorkspacePatch`, `upgradeWorkspaceOutboxMutation`, `LEGACY_TASK_MOVE_MESSAGE`). Every breaking change adds more shims, and only clients that already contain them benefit.
4. Nothing ties a Service deploy to the client releases that can read its output.

## Decision

- **One contract version.** `WORKSPACE_SYNC_CONTRACT_VERSION` in `@sigo/workspaces` is a single positive integer that covers every Workspace sync collection, the snapshot, delta and `caught_up` events, mutation inputs and results, and the replica row shapes. The Rust crates (`sigo-service-client`, `sigo-workspace-replica`) read the same number from a generated constant, never a hand-copied literal.
- **The version is part of the handshake.** The WebSocket subprotocol becomes `sigo-workspace-sync.v<N>`, and RPC requests send `Sigo-Sync-Contract: <N>`. The Service accepts exactly the current version. For any other version, it sends one `{ type: "upgrade_required", requiredVersion }` event, closes with code `4426` and reason `sync_contract_mismatch`, and sends no Workspace data. RPC answers `426` with the same JSON body.
- **Additive changes keep the version; breaking changes raise it.** Adding an optional field, a collection, an event type or an enum value that clients ignore keeps the version. Removing or renaming a field, changing a type, making a field required or tightening validation raises it. Row schemas keep zod's default stripping of unknown keys, so the Service can add fields before clients read them.
- **Task Activity queries allow new event kinds.** The `tasks.listEvents` response is read on demand and sits outside the sync schema export. Clients validate known events in full. For an unknown kind, clients validate the event and Task IDs, actor and timestamp, then show one plain line with the actor and time. The rest of the event carries no actions. Adding a kind that follows this rule keeps the contract version ([ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md)).
- **Clients stop instead of guessing.** A client that receives `upgrade_required` enters an `upgrade-required` sync state. It keeps its local replica readable, blocks writes, and shows one update surface: Desktop downloads and installs through the native updater, Web reloads to fetch the current bundle, Mobile links to the store build, and the `sigo` CLI tells the user to run `sigo update`. A row that fails validation is a protocol error, not a skipped row: the client reports the collection, entity id, failing path and contract version, and the session moves to `error`.
- **Replicas are rebuilt, not upgraded.** The contract version is part of the replica scope: the IndexedDB name (`sigo-workspace-sync:v<N>:…`) and the Rust replica's schema plan. When the version changes, the client discards the old replica and takes a fresh snapshot. `replica-upgrade.ts`, the `upgradeReplica` option and all client-side row, patch and outbox upgrade code are deleted.
- **Offline changes survive an update.** Every outbox entry records the contract version it was written against. Desktop and Mobile defer installing an update until the outbox is empty or the person chooses to install anyway. Entries left from an older version are not replayed: the client shows each one as a rejected change through the existing rejection notice, with its content available to copy. The CLI says once on stderr that there are some, and `sigo workspace unsent` lists them with their content and discards them.
- **The Service migrates its own history.** A breaking `WorkspaceStore` migration either rewrites retained change payloads into the new shape or raises the minimum retained sequence to the current sequence, so every client catches up from a snapshot. Clients never receive a delta in an older shape.
- **The Service checks what it sends.** In development and tests, `WorkspaceStore` validates every outgoing snapshot row and delta payload against the same contract schema the clients use, and throws on failure.
- **CI guards the contract.** Each collection, event and mutation schema is exported to JSON Schema under `contexts/workspaces/sync-contract/v<N>.json` and committed. `pnpm check:sync-contract` compares the current export with the committed file: additive differences pass and update the file; breaking differences fail unless the version has been raised and a new file added. A raised version marks the change as release-coupled: the Service deploy and the Desktop release must go out in the same promotion, following ADR-0041's tiers.
- **Only one version at a time, for now.** While Desktop updates itself, Web always serves the current bundle and Mobile ships through TestFlight, the Service supports only the current version, and an older client is stopped until it updates. When a public store build makes that unacceptable, the Service may add per-version encoders at its outgoing boundary, for example `encodeTaskRow(version)`, for a declared window of the current and previous versions. Those encoders live only at the Service edge, and CI fails when an encoder exists for a version below the supported minimum.

## Considered options

- **Expand and contract on every breaking change (emit `sortKey` beside `subTaskOrderKey` until old clients are gone).** This works when clients cannot be stopped, but every rename leaves dual fields across the Service, the TypeScript replica and the Rust replica, and nothing tells an old client that it is reading a shape it does not understand. ADR-0088 already carries such a period for status `anchor`. A version gate with forced updates removes the dual period.
- **Lenient client parsing (all fields optional, defaults on read).** Old clients would show wrong data instead of no data, such as ordering every Task by a missing key, and failures would still be invisible. This trades a loud failure for a quiet one.
- **Per-collection versions.** Finer-grained, but the Task, status, label and project shapes change together (ADR-0088, ADR-0089), and several numbers multiply the handshake and CI matrix for no current benefit.
- **Keep client-side replica upgrades.** Upgrades preserve the cache across a breaking change, but the cache is a copy of Service state that a snapshot rebuilds in seconds (Decision 0124's first-load state already covers it), and each upgrade is code that every client carries indefinitely.

## Consequences

- The first release under this ADR raises the contract version once, and every installed client that predates it is stopped with an update prompt instead of an empty list. Sigo Desktop 0.1.24 cannot show the prompt because it predates the handshake; it must be replaced by a release built from current `main`.
- `packages/sync-client` gains the `upgrade-required` state and loses silent row skipping; the Web, Desktop, Mobile and CLI shells each implement one update surface.
- `contexts/workspaces/src/contract/replica-upgrade.ts` and its tests are deleted, along with `LEGACY_TASK_MOVE_MESSAGE` and the replica upgrade hooks in `sync-session-lifecycle.ts`.
- Every breaking sync change now edits the contract version and the committed JSON Schema in the same commit, and its rollout couples the Service and Desktop releases.
- Collaborative document sync (`workspaces-api-collab.ts`) and Explainer sync keep their own protocols and are not covered by this ADR; they should adopt the same handshake rule when they next change shape.
