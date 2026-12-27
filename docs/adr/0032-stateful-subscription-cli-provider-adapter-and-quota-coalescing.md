---
status: accepted
---

# Stateful Subscription CLI Provider Adapter and Quota-Aware Coalescing

> **Amended 2026-12-26 by [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md).** `BotTask` and `Run` are replaced by Task and **Attempt**. An agent at its limit keeps its Attempt, shown as `Waiting for agent limit`. The brain and hand split stays.

Sigo Bots treat model access as orthogonal to the runtime environment: users can power a Bot with API keys/hosted models or with personal subscription CLIs (`Claude Agent SDK`, `codex app-server`, `Antigravity ACP`). On the Bot brain path, `@earendil-works/pi-ai` expects a stateless `Provider.stream(model, TranscriptContext, options)` contract where `pi-durable` owns tool definitions, transcripts, and compaction, whereas subscription CLIs are stateful local agent processes with built-in shell/file-editing tools and strict rolling quota windows (such as 5-hour or weekly caps).

## Decision

- **Brain/Hand tool separation.** Coding `Run`s spawned for a `BotTask` run unmodified coding CLIs inside `herdr-core` PTYs and Git worktrees with full native tools; when a `Run` reports `Needs you` (`Request` via OSC 7501), `Companion` intercepts it, escalating `Guardrail`s and out-of-policy questions to a `DecisionCard` and answering authorized routine questions via a logged, correctable `DelegatedAnswer`. Conversely, when a subscription CLI drives the **Bot brain** inside `@sigo/pi-brain-adapter`, built-in coding tools (bash, file write/edit) are explicitly disabled and only Sigo's `BotToolPack` is exposed via SDK custom tools or a loopback Unix-socket MCP bridge, ensuring no brain turn can bypass Sigo `Guardrail`s.
- **The Bot brain may use exactly Sigo's tools (amended by SIGO-1320).** Nobody can answer a permission prompt of a headless CLI, so Sigo allows the tools of its own MCP server on the command line: `--allowedTools mcp__sigo` for Claude Code, and `mcp_servers.sigo.*` with `default_tools_approval_mode="approve"` for Codex. The bridge serves only the tools of the turn. Sigo does not change the permission mode, and native tools stay off as before. When the owner's own Claude Code settings deny a tool of Sigo, the turn fails and names the tool instead of going on without it.
- **Ephemeral `(botId, compactionEpoch) -> cliSessionId` delta cursor.** Inside `@sigo/pi-brain-adapter`, the CLI `Provider` adapter tracks the live `cliSessionId` and `lastSyncedEntryId` keyed by `(botId, compactionEpoch)`. Consecutive turns within the same `compactionEpoch` append only delta messages and tool results to the existing CLI session to preserve upstream prompt caches and minimize subscription quota burn. Whenever `pi-durable` completes a `CompactionTask` (`compactionEpoch + 1`), rewinds/aborts, restarts `Companion`, or migrates the Bot across environments, the adapter discards the stale `cliSessionId` and seeds a fresh CLI session from `pi-durable`'s compacted `ContextView`.
- **Environment-scoped `QuotaWindowState` and `Waiting: quota` suspension.** When either a brain turn or a `herdr-core` `Run` hits a subscription quota window limit, `@sigo/model-access` records `QuotaWindowState(exhausted, resetsAt)` at the environment level (falling back to bounded exponential probe intervals when `resetsAt` is not machine-readable) and arms one wake timer (on Cloud environments, registering a `CloudEnvironmentDO` alarm and immediately hibernating the container). Affected `BotTask`s move to `Waiting` (`waitingReason: "quota"`), appearing under `In progress` in `Inbox` ([Design Decision 0049](../design/decisions/0049-bot-model.md)) rather than raising false errors.
- **Anti-storm inbox coalescing.** While an environment's `QuotaWindowState` is exhausted, a local computer is offline, or a Cloud environment is waking, repeated webhooks, condition hits, and `Run` events targeting the same `(botId, routineId | taskId)` coalesce in place by `(source, entityKey)` into a single batch delivery carrying the latest payload and event count. When quota resets or the environment reconnects, each affected target wakes at most one consolidated `BotTurn` instead of replaying a backlog storm into the fresh quota window.

## Considered Options

- **Replay the full `TranscriptContext` into a fresh CLI process on every brain turn.** Rejected: destroys CLI session prompt caching and exhausts 5-hour personal subscription windows orders of magnitude faster on long conversations.
- **Let the subscription CLI own the Bot brain's session and native tools directly, bypassing `pi-durable`.** Rejected: forks the Bot architecture between CLI-backed and API-backed Bots, loses `pi-durable` crash recovery and `ToolPark` suspension, and lets built-in shell tools bypass Sigo `Guardrail`s.

## Consequences

- `pi-durable` remains the single authority for brain execution flow and compaction across all model drivers while subscription CLI users keep native prompt-cache efficiency.
- Quota exhaustion becomes a quiet, zero-compute pause (`Waiting: quota`) that automatically resumes with bounded token usage when the subscription window resets.
