# Sigo Domain Model (Review Draft v4)

> Criteria: consistent ubiquitous language, single authority per state, unidirectional dependencies, and clear aggregate transaction boundaries.
> Changes from v1 to v2: `relay` returned to the context layer; `device` split into two models; `presence` demoted to a read model; `terminals` clarified as a projection rather than an aggregate; deployment mapping and consistency boundaries added.
> Changes from v2 to v3: accounts and relay replace invite codes ([ADR-0002](./adr/0002-accounts-and-relay-replace-invites.md)). `accounts` is implemented with better-auth; `PairingInvite` is removed and replaced by `AccessPolicy`, `PendingApproval`, and `AddDeviceTicket`; Host daemon proves its identity to the relay with its environment key instead of shared secrets.
> Changes from v3 to v4: 24/7 Sigo Bots and zero-knowledge Cloud environments added ([ADR-0030](./adr/0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md), [ADR-0031](./adr/0031-bot-agent-layering-capability-contexts-and-pi-engine-quarantine.md), [ADR-0032](./adr/0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md)). Six contexts added (`bots`, `skills`, `routines`, `connectors`, `model-access`, `cloud-environments`) with four React-free foundation packages (`sqlite-store`, `decision-protocol`, `bot-tooling`, `pi-brain-adapter`); `terminals` retains zero-orchestration purity while `bots` owns Bot brain orchestration over `bots.sqlite` and disposable `pi-engine.sqlite`.

---

## 0. Disambiguating three terms first

### relay

| Usage                    | Meaning                                                                                            | Location                                    |
| ------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Deployment unit          | Cloudflare Worker + Durable Object                                                                 | `apps/relay`                                |
| Bounded context          | Environment links, Secure channel admission, and one-time grants                                   | `contexts/relay`                            |
| Infrastructure component | Persistent outbound connection inside the Host daemon                                              | `environment/infrastructure/RelayConnector` |
| Runtime object           | One Durable Object per Environment holding its authenticated Host registration and paired carriers | `EnvironmentRelay` in `apps/relay`          |

These four share a name across different layers; code must always use the specific name: `RelayWorker` / `relay.EnvironmentLink` / `RelayConnector` / `EnvironmentRelay`.

### device

A single physical device is represented by **two separate models** in two contexts, correlated only by `deviceId` and never sharing an entity:

| Context                 | Model                | Meaning                                                | Authority   |
| ----------------------- | -------------------- | ------------------------------------------------------ | ----------- |
| `access` (environment)  | **TrustedDevice**    | Public key fingerprint, display name, revocation state | Environment |
| `notifications` (cloud) | **PushRegistration** | APNs/FCM token, alert preferences, last active time    | Cloud       |

Rationale: trust revocation on the environment and push registration in the cloud have independent lifecycles. Merging them into one entity creates a false invariant where deleting a cloud record looks like revoking environment access.

### agent

`Agent` is not an entity—it is a role of a `Terminal` whose foreground program has reported status via OSC 7501. Membership is determined strictly by core's `reported` field, never inferred on the client.

An agent's status word and current turn come from core. Inbox priority order is **`Needs you`** (`blocked`, `error`), **`Done`**, **`In progress`** (`working`), and **`Idle`**. A quiescent agent whose current `turn` exceeds the core label `herdr.seen` belongs in `Done`; otherwise it belongs in `Idle`. For externally created terminals without that label yet, a `done` status report counts as an unviewed completion. When Sigo creates a terminal, it initializes the label to `0`. Whenever a client displays a finished turn in the foreground, it acknowledges the seen turn. The Host daemon verifies the terminal and turn before writing the label to core. Label events trigger re-projection. Requests and errors can still be marked read per device.

Agents with a shared-layout pane form top-level rows, with live sub-agents nested along their parent chain. A sub-agent in `Needs you` promotes its parent row to `Needs you`, and an `In progress` sub-agent promotes an `Idle` parent row to `In progress`. Completion messages attach only to their respective entry. Group counts tally top-level rows; each group collapses independently, sorted newest-first by status timestamp. Pane ownership and ordering are computed by shared Inbox arrangement rules across all clients.

**Request identity** is `(coreId, address, created_ms, turn, status_ms)`. Core updates `status_ms` only when the status word changes; changing the prompt text (`msg`) within the same `blocked` period leaves both `status_ms` and `turn` unchanged, so Sigo treats it as the same request until core provides an explicit request ID (see [ADR-0007](./adr/0007-agent-status-inbox.md)).

**Fallback**: when an environment has no projectable agents, Inbox never fabricates status; it explains that no terminals on this computer have reported agent status yet and lists live terminals for direct opening.

---

## 1. Authoritative source facts (from source inspection)

### herdr-core

| Concept                      | Fact                                                                                                                                                                                                     | Modeling implication                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Core / CoreSession           | One process, one state; `HC_SESSION` allows multiple instances per computer                                                                                                                              | One Environment may contain multiple CoreSessions                |
| Terminal                     | `state` is only `live` / `finished`; 8 `reason` enum values                                                                                                                                              | Lifecycle state machine belongs to core                          |
| Kept                         | Remains `live` after `keep` is lost, `foreground=null`, attach/send `unavailable` until `restarted`                                                                                                      | Model `Capabilities`; do not treat `state` as a switch           |
| Status                       | Root record + ≤256 sub-records; `clear` clears sub-records; `turn+1` when root leaves `working`; `reported` never resets                                                                                 | Clients must never derive status                                 |
| Status fields (0.1.22 check) | 5 `state` values; `kind` (`blocked` only), `progress`, `app`, `msg`, `title`; `msg`/`title` are base64 on the wire (invalid entries dropped); `status_ms` changes only with status word; stream omits it | `msg` is the prompt text; `title` takes priority over name       |
| Handler / actor              | Core does not record who typed or replied; only "last active viewer sets size"                                                                                                                           | "Answered · <Device>" can come only from Sigo's own takeover log |
| Parent/children              | `parent` is fixed at launch; `notify`/`die_with_parent`/`rm`/`news`/`seen`/`noted` all live in core                                                                                                      | Parent-child relationships belong to core                        |
| Viewer                       | `observe`/`active`; last active sets size; 256 KiB credit; redraw if >4 MiB behind; capability negotiation                                                                                               | Transient protocol session                                       |
| Machine target               | Core link to another core, addressed as `box/t7`; inherits host environment authorization without separate Sigo device approval ([ADR-0024](./adr/0024-machine-target-inherits-host-authorization.md))   | Not a Sigo Environment; separate target in same workbench        |
| Doc store (`doc.get`/`set`)  | Arbitrary JSON ≤1 MiB with version CAS; `herdr-app` stores layout                                                                                                                                        | Layout is a client-shared document                               |
| Template                     | `command` / `ready` / `submit` / `stop` / `paste_gap_ms`                                                                                                                                                 | Launch policy                                                    |

### t3code (reference architecture)

- Two trust boundaries: cloud account/relay vs. environment session; a relay token is never an environment login. Sigo adopts this boundary with the stricter rule: **an `AccountSession` is never an `AccessSession`.** An Account can obtain a single-use `BootstrapGrant` bound to a device public key. The Host daemon verifies the grant after the authenticated Secure channel handshake and applies its own `AccessPolicy` to trust the device immediately or require approval. Revocation and approval toggles exist solely on the environment and cannot be changed by the cloud.
- Environment = the server running on a computer + the state it owns, with an identity that persists across restarts.
- Orchestration belongs to t3code because it owns agent lifecycles; **Sigo does not copy this**, because `herdr-core` is the lifecycle authority.

---

## 2. Bounded contexts (18 total)

### Cloud side · `apps/server` and `apps/relay` (two Workers, seven contexts)

| Context                                                                                                | Aggregates / Read models                                                                                                                                                                                                                                                           | Invariants                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Dependencies                                                                                                               |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **accounts**                                                                                           | `Account` (`plan`, `environmentQuota`), `AccountSession`, `DeviceAuthorization` (CLI code)                                                                                                                                                                                         | An environment belongs to one account; plan downgrade never unlinks existing environments, only blocks new links; phones and browsers do not consume quota; deleting an account unlinks all environments and revokes OAuth tokens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `relay` (link state for grants and environment lists)                                                                      |
| **relay**                                                                                              | `EnvironmentLink`, `TunnelAllocation`, `BootstrapGrant`, `SealedWebhookMailbox`                                                                                                                                                                                                    | `environmentId` cannot relink with a different key; grants are single-use, valid 60 s, bound to one device public key and one environment; inbound webhooks seal immediately with `ingressPublicKey` in memory so plaintext never persists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | — (`relay-tunnel` package only)                                                                                            |
| **notifications**                                                                                      | `PushRegistration`, `Delivery`; read models `PresenceSnapshot`, `BotPresenceSnapshot`                                                                                                                                                                                              | At most one delivery per `(environment, terminal, turn, state)` or `(environment, bot, cardId)`; payloads are end-to-end encrypted; revocation deletes registrations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `relay/contract`, `relay/schema` (link status), `terminals/contract`                                                       |
| **cloud-environments**                                                                                 | `CloudEnvironmentHost` (`Running \| Hibernated \| Waking`), `CloudRuntimeLedger` (daily bucket)                                                                                                                                                                                    | Container holds zero cloud-side plaintext sessions; `onWake` schedules DO alarms before hibernation; daily cloud runtime quotas follow account plans (`Free` 0 h/day, `Pro` 1 h/day, `Max` 4 h/day, [ADR-0046](./adr/0046-feature-plans-own-models-and-one-billing-channel.md)), and exhausting today's runtime locks continued execution while keeping `EncryptedBotReadSnapshot` history and local migration unlocked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `accounts/contract`, `relay/contract`                                                                                      |
| **workspaces**                                                                                         | `Workspace` (key, color, `version`, soft delete), `WorkspaceMembership` (`owner` \| `member`), `WorkspaceKeyAlias`                                                                                                                                                                 | Exactly one Owner per Workspace; a Workspace key is unique per Owner across live, deleted, and former keys; at most 100 live Workspaces per Owner; non-members get `NOT_FOUND`; every write passes `WorkspaceEntitlement`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `accounts` (session resolved by the API Worker)                                                                            |
| **Workspace content** (`tasks` plus the `workspaces` content modules, in `WorkspaceStore`)             | `Task` (`PAY-41`, status, owner, position in the sub-task tree), `Project` (status, lead, repositories, brief); `TaskEvent`, `ProjectEvent`, `TaskComment`; read models Project progress, sub-task progress                                                                        | A Task, Document, or Design belongs to at most one Project; a sub-task follows its parent's Project and a child Document follows its root Document's, stored only on the root and moved with it in one transaction; the Task tree has no cycles, and deleting a Task takes its live subtree under one `delete_root_id`; parent and sub-task statuses never change each other; Project progress is completed out of not-canceled Tasks and never stored; the only automatic Project status move is `Backlog`/`Planned` to `In progress` when its first Task starts; deleted Tasks and Projects restore for 30 days and keep their references until purge; table names match synced collection names ([ADR-0058](./adr/0058-projects-group-tasks-and-name-repositories-by-remote.md), [ADR-0059](./adr/0059-local-first-workspace-sync.md), [ADR-0064](./adr/0064-project-lifecycle-and-workspace-content-naming.md), [ADR-0074](./adr/0074-sub-task-tree-in-workspace-store.md)) | `workspaces` (roster, membership), `collab` (rich-text bodies)                                                             |
| **documents** ([ADR-0069](./adr/0069-documents-architecture.md); a content module in `WorkspaceStore`) | `Document` (tree position, Project link, icon, lifecycle), `DocumentThread` + `DocumentComment` (anchor value object), `Suggestion` + `SuggestionChange`, `DocumentRead`; read models `DocumentContents`, `DocumentSearch`, `DocumentBacklinks`; device-only `OfflineAvailability` | No cycles in the tree; only a root stores `project_id`; deleting takes the live subtree under one `delete_root_id` and restores it to the former parent or the top level within 30 days; a thread anchor never resolves automatically and Guests may comment; pending Suggestion changes never overlap, become `stale` when covered text changes, and are applied only after a checkpoint revision; Bots read Bot-facing markdown and write only Suggestions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `workspaces` (kernel, roster, rooms registry), `collab` (bodies, revisions, attachments), `tasks` (mentions, Project link) |

> Official deployment ([ADR-0040](./adr/0040-separate-api-and-relay-origins.md)): `apps/server` (the API Worker, the Service identity) owns Accounts, authentication, Environment links, credential issuance, notifications, Cloud environments, and the D1 schema. `apps/relay` (the Relay Worker, its own origin) owns Host registrations, Secure channel carrier admission and forwarding, and Live Preview: `EnvironmentRelay` (one Durable Object per environment) holds them, and Relay verifies Account JWTs locally against the API's public signing keys in D1. The API reaches Relay state through the private `RelayControl` entrypoint. Self-hosting runs both in one Worker (`apps/self-host`). All clients use Bearer sessions. A Bearer value may also be a Personal access token (`sigo_pat_...`, [ADR-0050](./adr/0050-personal-access-tokens-for-cli-and-automation.md)): the API resolves it per request to an in-memory account session without a session row, accepts it only on `/v1/*`, `/api/auth/get-session`, and `/api/auth/token`, and never treats it as a device. The static Web site is a third Worker. Workspace data lives in `apps/server` through the `workspaces` context (Workspace API under `/v1/workspaces`, [ADR-0044](./adr/0044-contract-first-orpc-for-workspace-apis.md)); writes pass a `WorkspaceEntitlement` port that always allows until subscription entitlements arrive in a later milestone ([ADR-0036](./adr/0036-personal-workspace-entitlement-and-service-split.md)).

> `PresenceSnapshot` is a read model, not a context: the environment is the sole publisher and the cloud stores only ciphertext. Fields are metadata only (`environmentId`, `terminalAddress`, `state`, `kind`, `title`, `turn`, `reported`, `updatedAt`) and **never include terminal bytes**.

> Initially, Host daemon ran the notifications context locally, stored device registrations and delivery records, and sent encrypted alerts directly to Expo. Starting in SIGO-81, the service exposes a notifications push gateway: linked Host daemons sync trusted-device tokens to the gateway (deleting on revocation) and submit sealed deliveries for the gateway to forward to Expo; unlinked Host daemons, services without a gateway, or explicit direct-Expo configs retain direct Expo delivery during transition. Inbox lists, relayed Inbox streams, and background alerts all read Host daemon's agent projection (`events.subscribe` snapshot + deltas, SIGO-71), overlaid with Inbox marks persisted in `notifications.sqlite` (read, snoozed, muted, SIGO-77; Host daemon is the sole writer and desktop windows read/write through it per ADR-0014); tapping an item still verifies live against core. Cloud `PresenceSnapshot` remains the target read model. Access revokes device trust first, Host daemon cleans up registrations, and restarts reconcile leftovers.

> Target architecture ([ADR-0007](./adr/0007-agent-status-inbox.md)): Inbox marks, delivery deduplication, and request verification stay on the environment; push dispatch lives in the service's notifications gateway, which stores only push tokens and forwards sealed payloads, while Live Activities go straight from the official gateway to APNs. Self-hosted services forward through the official gateway using per-`(app installation × environment)` push credentials.

### Environment side (Host daemon)

| Context          | Aggregates                                                                                                                                                          | Invariants                                                                                                                                                                                                                                                                                                             | Dependencies                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **access**       | `TrustedDevice`, `AccessSession`, `AccessPolicy`, `PendingApproval`, `AddDeviceTicket`                                                                              | Grants and tickets redeem at most once; grant account must match linked account; approvals bind public key fingerprints; revoking a key closes all its channels; scopes only narrow; `AccessPolicy` changes only locally or from a trusted device                                                                      | `relay/contract` (`BootstrapGrant`), `accounts/contract` (service metadata)                                      |
| **environment**  | `Environment` (`id`, `name`, `version`, `capabilities`, `routes[]`); read-only catalogs `CoreSession`, `Machine`; repository projection (branch, behind, worktrees) | `id` persists across restarts; route changes require confirmation; version incompatibility stops cleanly without silent downgrade; read-only catalogs never drive local decisions; `Machine` layout/terminal actions inherit host authorization ([ADR-0024](./adr/0024-machine-target-inherits-host-authorization.md)) | `access` (auth), `accounts/contract`, `relay/contract`, `hc-rpc`, `secure-channel`                               |
| **bots**         | `Bot` (`Soul`, `BotMemory`, `AutonomyLevel`, `GuardrailPolicy`), `BotConversation`, `BotTurn`, `BotTask` (`#41`, `Proof`), `DecisionCard`, `SettingsCard`           | One `BotConversation` per `Bot`; `Guardrail`s never answer by delegation; `Run`s attach as `(coreId, terminalAddress, worktree)` value objects owned by `herdr-core`; tainted `BotTurn`s cannot auto-write `MEMORY.md`                                                                                                 | `environment/server`, `decision-protocol`, `bot-tooling`, `sqlite-store`, `terminals/contract`, `relay/contract` |
| **skills**       | `Skill` (`SKILL.md` folder), `OfficialSkill`, `SkillVersion`                                                                                                        | Versions are immutable and inherit untrusted taint provenance; tainted turns require `DecisionCard` approval to save skills; skills never grant tool or connector permissions                                                                                                                                          | `bot-tooling`, `sqlite-store` (zero sibling context imports)                                                     |
| **routines**     | `Routine` (`Schedule \| Condition \| Webhook`), `ConditionState`, `WebhookEndpoint`, `InboundDelivery`                                                              | Deterministic `Condition` checks never call a model and re-arm only across hysteresis thresholds; webhook tokens persist as hashes only; backlog coalesces by `(source, entityKey)` while offline or paused on quota                                                                                                   | `cloud-environments/contract` (sealed webhook deliveries), `relay/contract`, `bot-tooling`, `sqlite-store`       |
| **connectors**   | `Connection` (environment-scoped), `ConnectionGrant` (per-Bot), `McpFrozenManifest`                                                                                 | Credentials persist encrypted inside the Host daemon only (never in cloud); owner-added MCP manifests freeze on review and disable on schema drift; `external_send` tools always require a `Guardrail` `DecisionCard`                                                                                                  | `relay/contract`, `decision-protocol`, `bot-tooling`, `sqlite-store`                                             |
| **model-access** | `ModelCredential`, `CliSubscription`, `ModelSlotConfig`, `QuotaWindowState`                                                                                         | Credentials and CLI subscriptions are environment-scoped and never silently fall back across billing modes; subscription window exhaustion sets `QuotaWindowState(resetsAt)` and moves active tasks to `Waiting (quota)`                                                                                               | `bot-tooling`, `sqlite-store` (zero sibling context imports)                                                     |

> Deployment target ([ADR-0062](./adr/0062-os-managed-host-daemon.md)): the OS supervises one Host daemon per state directory. Workers isolate Access and Relay, streams, the runtime, and the Workspace replica. Desktop installs and connects to the service and owns its native shell and Desktop account session. The Electron-hosted Host daemon described in [ADR-0006](./adr/0006-desktop-hosted-companion.md) is the deployment being migrated.
>
> Clients use one versioned contract with two identity classes ([ADR-0014](./adr/0014-one-environment-service-per-computer.md), [ADR-0062](./adr/0062-os-managed-host-daemon.md)). Local workbenches and the Sigo CLI connect as **Local owner** through the Unix socket or authenticated browser loopback. Remote clients negotiate one Secure channel per device and Environment over Relay. Relay admits the Account and forwards ciphertext. The Host daemon alone authenticates device trust and dispatches operations. See [ADR-0066](./adr/0066-one-secure-channel-per-device-and-environment.md). The Sigo CLI's account credential is independent of Environment trust. For cross-Computer access, the local Host daemon acquires device trust using its Environment key. It also classifies local CLI calls for **Agent context** and owns the Inbox approval gate for those calls ([ADR-0063](./adr/0063-sigo-cli.md)).

A remote Access session starts when the Secure channel handshake authenticates a Trusted device or when an authenticated channel completes enrollment. Grant and ticket redemption require the device to acknowledge the authenticated Host reply first. While approval is pending, the device can read or cancel only its own request. The session ends with the channel, sign-out, or revocation. A reconnect authenticates the device key again. It never reuses a cookie lease or an earlier request proof. The historical SQLite lease table remains inert so an installed supervisor can validate the schema of a replacement Access worker.

### Shared on both sides · headless (shared by clients and the Host daemon)

| Context           | Models                                                                                                                              | Invariants                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Dependencies                                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **terminals**     | **Projections** `Terminal`, `InboxEntry`, `Capabilities`; app service `TerminalCommands`                                            | Status/turn/parent come solely from core; commands forward without predicting; `live && !foreground` = `awaiting-shell`; `finished` terminals cannot be attached                                                                                                                                                                                                                                                                                                                                            | `environment` (connection port)                                                                                                                     |
| **layout**        | `LayoutSnapshot` (`version`, `spaces[]`); `Space` (`name`, `folder`) / `Tab` / `Pane` tree                                          | Writes always carry `version` and fail on conflict; broken pane references keep a placeholder; only standard fields are written (no private fields); terminals carry shared `herdr.space` / `herdr.tab` labels; space order is grouped by checkout and written back to converge with Herdr App; the worktree entrance opens or creates spaces via target repo projection without storing bindings; `hc machine` remote cores act as independent workbench targets deduplicated by remote core ID (SIGO-200) | `terminals/contract` (`TerminalAddress` value object), `environment/contract`, `environment/server`                                                 |
| **files**         | **Projections** `FilesRoot`, `WorkingTreeChanges`, `AgentWrite`; app service `FilesReader`                                          | Read-only; every path is resolved inside a Files root opened from a terminal (or from that terminal's own output), after `realpath`; `git status` runs only for watched roots, single-flight and throttled; contents are never persisted by clients ([ADR-0038](./adr/0038-files-context-and-files-channel.md))                                                                                                                                                                                             | `terminals/contract`, `environment/contract`; `files/server` also uses `environment/server` (shared hardened Git runner & `CoreMachineTarget` port) |
| **conversations** | **Projection** `Conversation` (`ConversationEntry[]` read from an agent's own transcript); app service `ConversationChannelSession` | Read-only; a terminal maps to a transcript only through its agent's own pid record, never by guessing; terminals on a remote machine are not mapped to local files; nothing is persisted by clients; every frame fits the channel's message limit ([ADR-0012](./adr/0012-chat-view-from-agent-transcripts.md))                                                                                                                                                                                              | `terminals/contract`                                                                                                                                |

### Dependency graph

```
Cloud:        relay ← accounts ; relay/contract + relay/schema + terminals/contract ← notifications
              accounts/contract + relay/contract ← cloud-environments
              collab/schema ← workspaces ← tasks ← documents (ADR-0069)
Environment:  accounts/contract + relay/contract ← access ← environment (also accounts/contract, relay/contract)
              environment/server ← bots ; cloud-environments/contract ← routines
              (skills, connectors, model-access have zero sibling context imports; Bot capability contexts are wired solely in apps/host-daemon)
Shared:       environment ← terminals ; terminals/contract + environment ← layout ; terminals/contract + environment/contract (+ environment/server in files/server) ← files ; terminals/contract ← conversations
Bot packages: sqlite-store ← decision-protocol ← bot-tooling ← pi-brain-adapter (quarantines @earendil-works/pi-* & CLI SDKs)
Protocol:     hc-rpc ← environment ; relay-tunnel ← relay, environment
```

Acyclic. Only `/contract` may cross trust boundaries.

---

## 3. State ownership

[ADR-0036](./adr/0036-personal-workspace-entitlement-and-service-split.md) defines the target service boundary. `apps/server` owns Accounts, authentication, account-to-Environment links, and Workspace data. Relay owns encrypted transport, and Environments retain device trust and execution authority. The table below describes the existing runtime.

| State                                                                                      | Authority                | Sigo's role                                |
| ------------------------------------------------------------------------------------------ | ------------------------ | ------------------------------------------ |
| Account, plan, quota, `AccountSession`, device codes                                       | Cloud                    | Owns                                       |
| `EnvironmentLink` / Tunnel / `BootstrapGrant`                                              | Cloud                    | Owns                                       |
| `PushRegistration` / `Delivery`                                                            | Cloud                    | Owns                                       |
| `PresenceSnapshot`                                                                         | Published by env         | Encrypted cloud projection                 |
| `TrustedDevice` / `AccessSession` / `AccessPolicy` / `PendingApproval` / `AddDeviceTicket` | Environment              | Owns                                       |
| Environment identity and routes                                                            | Environment              | Owns                                       |
| `CoreSession` / `Machine` catalogs                                                         | `herdr-core`             | Read-only catalog                          |
| `Terminal` / `Status` / `Turn` / `Parent`                                                  | `herdr-core`             | Projection only                            |
| Agent status, turn, seen progress, and request staleness                                   | `herdr-core`             | Source facts and labels                    |
| `InboxMark` (read, snoozed, muted, pinned)                                                 | Environment              | Owns                                       |
| Takeover log (which trusted device took control/typed and when via Sigo)                   | Environment              | Owns (bounded)                             |
| Desktop focus (for Handoff: last viewed terminal, away state)                              | Environment              | Owns (transient)                           |
| Terminal bytes and screen                                                                  | `herdr-core`             | Forwards only                              |
| Spaces / tabs / panes                                                                      | Client-shared layout     | Owns (via CAS)                             |
| `CloudEnvironmentHost` / `CloudRuntimeLedger`                                              | Cloud                    | Owns (zero plaintext conversation state)   |
| `SealedWebhookMailbox`                                                                     | Cloud (transient)        | Stores X25519 sealed ciphertexts until ack |
| `BotPresenceSnapshot` / `EncryptedBotReadSnapshot`                                         | Published by env         | Encrypted cloud/R2 read projections        |
| `Bot`, `Soul` (`SOUL.md`), `BotMemory` (`MEMORY.md`), `BotConversation`, `BotTurn`         | Environment              | Owns (`bots.sqlite` + Bot files)           |
| `BotTask` (`#41`), `Proof`, `DecisionCard`, `SettingsCard`, `DelegatedAnswer`              | Environment              | Owns (`bots.sqlite`)                       |
| `Skill` / `SkillVersion`, `Routine` / `ConditionState`, `Connection`, `QuotaWindowState`   | Environment              | Owns (`bots.sqlite` namespaced tables)     |
| Active brain fibers, prompt-cache window, compaction `head`, `ToolPark` signals            | Environment (disposable) | Engine cache in `pi-engine.sqlite`         |

---

## 4. Consistency boundaries

Must stay within a single transaction / critical section:

| Rule                                      | Boundary                                                                                                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enforce quota when linking an environment | Inside `relay`: single conditional D1 insert checking quota and inserting `EnvironmentLink` atomically                                                                                                                          |
| Redeem grant / ticket at most once        | Inside `access`: record the used grant `jti` or consume the ticket and atomically create a `TrustedDevice` or `PendingApproval`                                                                                                 |
| Approve a pending device                  | Inside `access`: resolve the pending request and create a `TrustedDevice` atomically. The waiting channel reads its own approval via an internal receipt.                                                                       |
| Revoking a device revokes all sessions    | Single transaction inside `access`                                                                                                                                                                                              |
| Layout writes                             | Client: `doc.set` with version CAS                                                                                                                                                                                              |
| Document move, delete, restore, purge     | Inside `WorkspaceStore` (documents module): cycle check + `position` write, or subtree `delete_root_id` stamp/restore, plus `document_events` in one transaction (ADR-0069)                                                     |
| Apply a Suggestion change                 | `WorkspaceStore` checks `pending` → `CollabRoom` closes a checkpoint revision and writes one Yjs change → `WorkspaceStore` marks `applied`; a failure before the last step leaves the change `pending` and retryable (ADR-0069) |
| Space order                               | Derived identically by all clients; full order written at once, rejected as stale if ID set differs (SIGO-198)                                                                                                                  |
| Delivery deduplication                    | Inside `notifications`: `Delivery` unique key                                                                                                                                                                                   |
| Settle `DecisionCard` / `SettingsCard`    | Inside `apps/host-daemon` (`bots.sqlite`): CAS card status + mutate `BotTask`/`Routine`/`ConnectionGrant` + append receipt + enqueue `engine_outbox` atomically                                                                 |
| Brain tool domain writes                  | Inside `bots.sqlite`: idempotent commit keyed by `(botId, piToolCallId)` before returning result or `ToolPark` to `pi-durable`                                                                                                  |
| Cloud runtime lease & quota lock          | Inside `cloud-environments`: check/debit `CloudRuntimeLedger` + transition `CloudEnvironmentHost` atomically                                                                                                                    |

Must be eventually consistent:

| Rule                                     | Mechanism                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Terminal projection consistent with core | `events.subscribe` + sequence reconciliation + reconnect snapshot                                                                                                  |
| Document projections vs. live body       | `CollabRoom` `BodySettled` writes title, `document_contents`, FTS rows, backlinks, thread anchor states, and attachment refs; rebuildable from the body (ADR-0069) |
| Room generation vs. clients and anchors  | Room re-encodes thread and Suggestion anchors before flattening; stale-generation clients are refused and replay unsynced edits as block patches (ADR-0069)        |
| Presence consistent with Terminal        | Host daemon publishes from core events; monotonic `turn`, older snapshots dropped                                                                                  |
| Tunnel status vs. environment link       | Environment report after relay reconnect is authoritative                                                                                                          |
| Account deletion vs. environment trust   | Cloud unlinks and stops signing grants; existing `TrustedDevice` records stay under environment control while local status shows account unlinked                  |
| `bots.sqlite` outbox vs. `pi-engine`     | Deterministic `operationId` / `SignalKey` replay on startup; `pi-engine.sqlite` is rebuildable from `SOUL.md`, `MEMORY.md`, and `bot_compaction_mirror`            |
| Cloud Bot read snapshots vs. live Bot    | Monotonic `snapshotSeq` encrypted by the Host daemon on turn settle and pre-hibernation; live Secure channel supersedes snapshot when connected                    |

---

## 5. DDD self-check

| Check                                  | Verdict                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| One term, one meaning                  | Pass (`relay`, `device`, `agent`, `session` disambiguated)                                                    |
| Context ≠ deployment unit              | Pass (`relay` Worker hosts 3 contexts; Host daemon hosts Environment contexts)                                |
| Aggregates have transaction boundaries | Pass (`accounts`, `relay`, `access`, `environment`, `layout`; **`terminals` has no aggregate by design**)     |
| No shared entities across contexts     | Pass (`device` split in two; `layout` references only the `TerminalAddress` value object)                     |
| Acyclic dependencies                   | Pass                                                                                                          |
| Single authority per piece of state    | Pass (Section 3)                                                                                              |
| Explicit anti-corruption layers        | `hc-rpc` (wire), `layout` (external layout contract), `relay` (proof verification)                            |
| Reasonable context size                | Largest is `environment` (1 owned aggregate + 2 read-only catalogs); accepted under "read-only never decides" |
| Ubiquitous language naming             | `relay`, `access`, `terminals`, `layout` are domain terms; `accounts` is generic but acceptable               |
| No premature abstractions              | No `billing` or `audit` contexts                                                                              |

**Known residual risks**

1. `environment` holds both owned state and read-only core catalogs → Rule: read-only catalogs must never drive local decisions, enforced by tests.
2. `terminals` could drift into an aggregate as features grow → Rule: forbid local state writes; projections must match core snapshots field-for-field.
3. `layout` depends on the external `herdr-app` schema → Rule: carry schema version and pass through unknown fields so other clients' data is never dropped.
4. `notifications` presence can briefly lag behind live terminal state → Mitigate with monotonic `turn` + TTL; live UI always trusts the active attach stream.

---

## 6. Frozen terminology

| Term                       | Definition                                                                                                     | Avoid                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `Environment`              | Host daemon and its connected cores (shown as `Computer` in user-facing UI per ADR-0029)                       | `machine` / `host` / `server`     |
| `Machine target`           | Remote core linked via `hc machine`, prefixed in addresses (`Remote machine` in user-facing UI per ADR-0029)   | Do not use for `Environment`      |
| `CoreSession`              | A core instance identified by `HC_SESSION`                                                                     | Bare `session`                    |
| `Account`                  | A user's identity on a Sigo service                                                                            | `user`                            |
| `AccountSession`           | Device sign-in session against an account (better-auth, Bearer)                                                | Never use as `AccessSession`      |
| `AccessSession`            | In-memory authorization bound to one Secure channel and its authenticated Trusted device                       | Bare `session`                    |
| `AccessPolicy`             | Environment policy for new devices: immediate trust or require approval                                        | Never store in cloud              |
| `PendingApproval`          | New device waiting for verification-code approval from a trusted device or local owner                         | `invite`                          |
| `VerificationCode`         | Short code derived from environment public key, device public key, grant challenge, and committed device nonce | `PIN` / `pairing code`            |
| `AddDeviceTicket`          | One-time QR credential issued locally on an environment; redeeming counts as pre-approved                      | `invite`                          |
| `DeviceAuthorization`      | CLI device-code sign-in (RFC 8628)                                                                             | Confusing with `TrustedDevice`    |
| `Service`                  | Backend providing accounts and relay (official or self-hosted)                                                 | `server` / `cloud`                |
| `AttachSession`            | Transient viewer stream                                                                                        | Persisting                        |
| `Terminal`                 | Core's terminal record (projected only by Sigo)                                                                | `agent`                           |
| `Agent`                    | Role of a `Terminal` that has reported status via OSC 7501                                                     | Treating as a separate entity     |
| `Status` / `StatusRecord`  | Root status and sub-records                                                                                    | Deriving locally                  |
| `Turn`                     | Number of times root status has left `working`                                                                 | Using timestamps instead          |
| `Space` / `Tab` / `Pane`   | Layout hierarchy                                                                                               | `workspace`, `project`            |
| `LayoutSnapshot`           | Snapshot of the shared `herdr-app` layout                                                                      | Treating as core state            |
| `TrustedDevice`            | Public-key device trusted by an environment                                                                    | Confusing with `PushRegistration` |
| `PushRegistration`         | Cloud push notification registration                                                                           | Confusing with `TrustedDevice`    |
| `PresenceSnapshot`         | Metadata published by an environment and stored encrypted in the cloud                                         | Including terminal bytes          |
| `EnvironmentLink`          | Link between an account and an environment                                                                     | `relay`                           |
| `TunnelAllocation`         | Transport resource reaching an environment                                                                     | Treating as a domain entity       |
| `BootstrapGrant`           | Single-use Service credential for an Account, bound to a device public key and an Environment                  | Bare `token`                      |
| `Host daemon`              | OS-managed Environment service                                                                                 | `Host daemon`                     |
| `Sigo CLI`                 | Account-wide client and local Host daemon management commands                                                  | Confusing with `hc`               |
| `Agent context`            | Local CLI call from within a coding agent's process ancestry                                                   | Treating as a trust boundary      |
| `Bot`                      | Persistent teammate bound to one `Environment` (`Soul` + `BotMemory` + single `BotConversation`)               | `local bot` / `cloud bot`         |
| `BotConversation`          | Single continuous conversation of a `Bot`                                                                      | `thread` / `bot session`          |
| `BotTurn`                  | One wake-to-idle reasoning cycle of a `Bot` inside its `BotConversation`                                       | `Run` / `fiber`                   |
| `BotTask`                  | User-visible unit of Bot work (`#41`) entering `Inbox` as one row and producing `Proof` (`Delivery evidence`)  | `ticket` / `issue`                |
| `Run`                      | `herdr-core` terminal + agent + worktree executing work for a `BotTask` (internal term, never in UI)           | Exposing `Run` in UI              |
| `DecisionCard`             | Structured prompt (`Question \| Guardrail \| Delivery \| Error`) settled across trusted devices                | `approval` / `proposal`           |
| `Skill`                    | On-demand `SKILL.md` procedural guide with immutable version provenance and untrusted taint tracking           | `plugin` / `playbook`             |
| `Routine`                  | Standing Bot job pairing one `Trigger` (`Schedule \| Condition \| Webhook`) with instructions                  | `cron job` / `strategy`           |
| `Connector` / `Connection` | External service definition (`Connector`) and environment-encrypted credentialed instance (`Connection`)       | Cloud-stored user OAuth secrets   |

---

## 7. Package layout and boundaries

```
apps/
  web/ desktop/ mobile/        Three client shells
  cli/                         Sigo CLI
  server/                      API Worker: accounts · relay · notifications · cloud-environments · workspaces · tasks · collab
  relay/                       Relay Worker (+ DO): accounts · relay · cloud-environments
  self-host/                   server + relay in one Worker
  host-daemon/                 Environment and shared contexts · bots · skills · routines · connectors · model-access · pi-brain-adapter · Workspace replica (workspaces · tasks)

contexts/            side     package entry points (package.json "exports")
  accounts/          cloud    server contract client headless schema
  relay/             cloud    server contract client schema
  notifications/     cloud    server contract gateway email schema
  cloud-environments/ cloud   server contract client headless schema
  workspaces/        cloud    server contract client headless schema
  tasks/             cloud    server contract client headless identifier
  access/            env      server contract client headless
  environment/       env      server contract client headless protocol-session account-link-snapshot
  bots/              env      server contract client headless testing
  skills/            env      server contract client headless
  routines/          env      server contract client headless
  connectors/        env      server contract client headless
  model-access/      env      server contract client headless
  terminals/         shared   server contract client
  layout/            shared   server contract client
  files/             shared   server contract client headless
  conversations/     shared   server contract client headless

packages/
  hc-rpc/ relay-tunnel/ terminal-vt/ terminal-renderer/ terminal-view/ streaming-render/ code-view/
  sqlite-store/ decision-protocol/ bot-tooling/ pi-brain-adapter/
  collab/ state/ commands/ keymap/ design-tokens/ brand/
```

Internal folders (`domain/`, `application/`, `infrastructure/`) vary by context and are never imported across packages. Entry gates: `/contract` defines wire shapes; `/server` holds non-rendering runtimes (Worker or Host daemon) with no React; `/client` holds React-free device protocol flows; `/headless` holds multi-client React hooks with no JSX.

---

## 8. Explicitly out of scope

- No agent orchestration inside `@sigo/terminals` (`herdr-core` remains sole authority for terminal and `Run` lifecycles; Bot brain orchestration lives strictly in `@sigo/bots` and its sibling capability contexts per [ADR-0031](./adr/0031-bot-agent-layering-capability-contexts-and-pi-engine-quarantine.md)).
- No modeling of holders, PTYs, or program lifecycles (owned by core).
- No client-side recomputation of `status`, `turn`, `parent`, `news`, or `seen`.
- Do not use the terms `workspace`, `project`, or `thread` for Sigo layout entities.
- No `diff` or `exec` contexts: working-tree changes belong to `files` ([ADR-0038](./adr/0038-files-context-and-files-channel.md)), and `terminals` keeps its command service extensible.
- `files` is read-only in v1: no writes, renames, or deletes.
- No `billing` context in v1; plans use static config until paid tiers exist.
- No guest links, peer links, or MCP entry points in phase one.
- No invite codes, LAN pairing, or manual URL sharing; low-latency LAN connections will come automatically from direct WebRTC.
- No password sign-in—GitHub, Google, and Apple only.
