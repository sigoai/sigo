---
status: accepted (amended by ADR-0103)
---

# Container-Unified Bot Runtime and Zero-Knowledge Cloud Environments

> Amended by [ADR-0103](./0103-a-bot-is-a-real-agent-session.md): there is no Bot brain in the environment. A Cloud computer runs the same agent session as any other computer; container lifecycle and sealed webhooks stay and are taken up again in step 3. The snapshots written after a Bot turn go.

Sigo Bots ([Design Decision 0049](../design/decisions/0049-bot-model.md)) must run both on user-owned computers (macOS, Linux, or self-hosted VPS) and on Sigo-hosted 24/7 Cloud environments ([Design Decision 0054](../design/decisions/0054-cloud-environment-quota.md)), while upholding three constraints: one Bot model and codebase across local and cloud hosts, strict end-to-end zero-knowledge boundaries on `apps/relay` ("conversation and code context never pass through the Sigo backend"), and orthogonal model drivers supporting both HTTP API keys/hosted models and stateful personal subscription CLIs (`Claude Agent SDK`, `codex app-server`, `Antigravity ACP`).

Cloudflare's Agents SDK provides `agents/harness/pi` (`PiHarness`), which runs `@earendil-works/pi-durable` directly inside a Cloudflare Durable Object (`workerd`) over plaintext DO SQLite. However, running a Cloud Bot's brain inside a Worker Durable Object would store plaintext conversations, `SOUL.md`, `MEMORY.md`, and connector credentials on the Sigo backend, split the Bot host into two incompatible runtimes (`Node Companion` locally vs. `workerd DO` in the cloud), and fail whenever a user selects a stateful personal subscription CLI (which requires a Linux child process and cannot run in `workerd`).

## Decision

- **Companion is the sole Bot brain host across all environments.** In local computers, self-hosted VPS servers, and Sigo Cloud environments alike, the Bot brain runs inside the environment's Node.js `Companion` process driving `@earendil-works/pi-durable` (`@earendil-works/pi-durable/storage/sqlite/node`), paired with `herdr-core` over local `HC_SOCKET` for coding `Run`s (`worktree + terminal + unmodified coding CLI`). `agents/harness/pi` (`PiHarness` in Worker DO) is not used.
- **`CloudEnvironmentDO` controls container lifecycle, alarms, and backups without seeing plaintext.** Adapted from Sigla's `BotComputer` controller into `@sigo/cloud-environments` inside `apps/relay`, `CloudEnvironmentDO` manages one isolated Cloudflare Container (`Running | Hibernated | Waking`), coalesces concurrent boots, persists `/workspace` and Companion state via `@cloudflare/sandbox` `DirectoryBackup` to R2 on hibernation, meters active container seconds against `CloudRuntimeLedger`, and schedules DO `alarm` wake-ups from `min(piNextWakeAt, nextRoutineAt)` reported by `Companion` before hibernation. Inside the container, `Companion` connects back through `RelayConnector` using standard environment keys and `TrustedDevice` end-to-end encryption.
- **Sealed-box webhook ingress and stateless OAuth bounce.** When a `Webhook` trigger is created, `Companion` registers an environment X25519 `ingressPublicKey` and token hash with `apps/relay`. Inbound third-party webhooks are immediately sealed in Worker memory (`X25519` sealed box) before queueing in the relay DO; webhook HMAC secrets and OAuth tokens for `Connected services` live exclusively inside `Companion`, with `apps/relay` acting only as a stateless `/oauth/callback` redirector. Migrating a Bot atomically repoints its webhook route to the target environment's `environmentId` and `ingressPublicKey` so external webhook URLs never change.
- **Zero-wake encrypted read snapshots.** Before entering `Hibernated` and after each settled `BotTurn`, `Companion` uploads an environment-key-encrypted `BotPresenceSnapshot` (sidebar metadata + cloud `queuedCount`) and an R2 `EncryptedBotReadSnapshot` (recent `BotConversation` window, `BotTask`s, `DecisionCard`s, and `Proof` diffs). Trusted devices decrypt and browse history, tasks, and delivery evidence with zero container wake latency and zero runtime cost--including when a local computer is offline or monthly cloud runtime quota is 100% exhausted ([Design Decision 0054](../design/decisions/0054-cloud-environment-quota.md)).

## Considered Options

- **Run Cloud Bot brains in a Cloudflare Durable Object via `agents/harness/pi` and wake containers only for coding `Run`s.** Rejected: breaks the end-to-end encryption boundary, duplicates the Bot host across `workerd` and Node.js, cannot run personal subscription CLIs without waking a container anyway, and forces heterogeneous export/import on local-to-cloud Bot migration.
- **Keep Cloud Environment containers running 24/7 without hibernation or read snapshots.** Rejected: wastes metered container compute while idle and deadlocks history viewing when monthly cloud quota reaches zero (waking would spend exhausted quota; refusing to wake without a read snapshot would block viewing).

## Consequences

- Local macOS/Linux desktops, free 24/7 user VPS instances, and paid Sigo Cloud environments execute the exact same `Companion + herdr-core` binary/code path.
- Cold messages or webhook triggers arriving while a Cloud environment is `Hibernated` incur container wake latency (a few seconds), whereas reading conversations, tasks, and delivery evidence on any trusted device is instant and free via `EncryptedBotReadSnapshot`.
- Routine templates default to push `Webhook` triggers; polling `Condition` routines on Cloud environments align to coarse wake ticks and immediately re-hibernate when deterministic `Check`s do not hit.
