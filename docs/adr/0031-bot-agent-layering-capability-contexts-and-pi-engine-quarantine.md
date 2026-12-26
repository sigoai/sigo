---
status: accepted
---

# Bot Agent Layering, Hub-Free Capability Contexts, and Pi Engine Quarantine

> **Amended 2026-12-26 by [ADR-0103](./0103-one-task-kept-on-a-computer-or-a-workspace.md) and [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md).** The `BotTask` aggregate and `Run` are gone. A Bot holds no Task; the Bots context owns **Attempts** and refers to terminals by ID, and herdr-core stays the sole authority for terminal lifecycle.

_Amended by [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md): the Bot capability servers are Rust crates. Their TypeScript server code and the `decision-protocol`, `bot-tooling` and `pi-brain-adapter` packages are deleted; the five TypeScript contexts keep only their contract, client, headless and testing entries._

Sigo's 24/7 Bot spans conversation orchestration, multi-run task verification, reusable `SKILL.md` playbooks, scheduled/conditional/webhook routines, external service connectors (GitHub, Linear, Sentry, Slack, custom MCP), and multi-mode model access. Packing these concerns into a single `@sigo/bots` context would couple Bot-scoped aggregates (`Bot`, `BotTask`, `Routine`) with Environment-scoped aggregates (`Connection`, `ModelCredential`, `QuotaWindowState`), create a monolithic migration sequence, and force core orchestration to edit closed unions whenever a capability adds tools or cards. Conversely, letting `@earendil-works/pi-durable` (`1.x`, forward-only schema migrations, internal `Tx` restricted to Pi tables) act as the primary store for conversations or domain entities would leak experimental SDK types into the domain and risk losing business state on engine upgrades or replacement.

## Decision

- **Six orthogonal Bounded Contexts and four React-free foundation packages.**
  - Foundation packages (`packages/*`, zero context imports): `@sigo/sqlite-store` (namespaced SQLite migration runner enforcing table prefixes across `node:sqlite` and DO SQLite, plus multi-repository single-transaction coordination), `@sigo/decision-protocol` (`DecisionCard` optimistic CAS lifecycle, `intentHash` deduplication, expiry, and open `DecisionKindSpec<K>`), `@sigo/bot-tooling` (`BotToolPack`, open `ToolEffect`, `CapabilityGate`, untrusted-content nonce wrapping, context budgets, and the Pi-free `BrainEnginePort`), and `@sigo/pi-brain-adapter` (the sole package permitted to import `@earendil-works/pi-*`, `@earendil-works/chord`, and subscription CLI SDKs, enforced by `sigo/boundaries`).
  - Environment & multi-client contexts (`contexts/*`, exporting `./contract`, `./server`, `./client`, `./headless`): `@sigo/bots` (`bot_*` + `SOUL.md` / `MEMORY.md`), `@sigo/skills` (`skill_*` + standard `<env>/skills/*/SKILL.md` directories with untrusted taint provenance), `@sigo/routines` (`routine_*`), `@sigo/connectors` (`conn_*`), and `@sigo/model-access` (`model_*`). Existing `@sigo/environment` and `@sigo/terminals` (`herdr-core`) remain the execution substrate, avoiding a duplicate `execution-target` context.
  - Cloud & multi-client context: `@sigo/cloud-environments` in `apps/relay` (`CloudEnvironmentHost` and `CloudRuntimeLedger`), depending unidirectionally on `@sigo/accounts/contract` and `@sigo/relay/contract`.
- **Zero horizontal imports; `apps/companion` is the sole Environment composition root.** `@sigo/bots`, `@sigo/skills`, `@sigo/routines`, `@sigo/connectors`, and `@sigo/model-access` never import one another's runtime modules. Cross-context interactions (routine hits waking a `BotTurn`, external writes opening a `Guardrail` `DecisionCard`, `BotTask` consulting `QuotaWindowState`) are declared as narrow ports on the consumer and wired in `apps/companion`.
- **Shared physical `bots.sqlite` for domain truth; isolated `pi-engine.sqlite` for disposable execution state.**
  - All five Environment Bot contexts share `bots.sqlite` under `schema_migrations(namespace, version)` with strict table-prefix assertions (`bot_`, `skill_`, `routine_`, `conn_`, `model_`) so `apps/companion` commits cross-context user actions (such as answering a `SettingsCard` to enable a `Routine` or `ConnectionGrant`) in one atomic SQLite transaction.
  - `bots.sqlite` plus `SOUL.md`, `MEMORY.md`, and `skills/` are the 100% authoritative source of truth--including the normalized `BotConversation` item stream rendered by clients.
  - `@sigo/pi-brain-adapter` runs `@earendil-works/pi-durable` in a separate `pi-engine.sqlite` file holding only active fibers (`GenerationTask`, `ToolTask`, `CompactionTask`), prompt-cache context windows, and `ToolPark` wake signals. Domain tools commit side effects to `bots.sqlite` first (idempotent on `(botId, piToolCallId)`) before parking; external events commit to `bots.sqlite` with an `engine_outbox` row before submitting idempotent `operationId`s or signals to Pi. `CompactionHooks` mirror rolling summaries and verified `ConstraintLedger` entries back to `bots.sqlite` so `pi-engine.sqlite` can be deleted and rebuilt at any time without losing user history, tasks, cards, or memory.
- **Amend `docs/domain-model.md` Section 8.** The rule "no agent orchestration / threads / providers" is scoped strictly to `@sigo/terminals` (`herdr-core` remains sole authority for terminal and `Run` lifecycles), while Bot brain orchestration belongs to `@sigo/bots` and its sibling capability contexts.

## Considered Options

- **Single `@sigo/bots` context for all Bot features.** Rejected: conflates Environment-scoped credentials/quota windows with Bot-scoped tasks/routines and recreates the monolithic migration and tool-registry bottleneck seen in Sigla pre-ADR-0327.
- **Use `pi-durable` `entries` and `documents` as the primary conversation and card store.** Rejected: couples client projections, cold archives, and local-to-cloud migration bundles to Pi's internal experimental schema and prevents single-transaction ACID updates across `DecisionCard`, `BotTask`, `Routine`, and `ConnectionGrant`.

## Consequences

- Adding a connector, routine trigger, or model provider touches only its owning context and `apps/companion` wiring, verified mechanically by zero-exemption boundary lint rules.
- Storing normalized `BotConversation` items in `bots.sqlite` alongside `pi-engine.sqlite` duplicates active-window message text on disk (a few megabytes per Bot), trading negligible local storage for full transactional integrity, clean migration bundles, and zero lock-in to `@earendil-works/pi-durable` schema internals.
