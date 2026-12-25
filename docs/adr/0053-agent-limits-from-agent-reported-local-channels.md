---
status: accepted (amended by ADR-0102)
---

# Agent Limits from Agent-Reported Local Channels

> Amended by [ADR-0102](./0102-one-chat-state-computed-by-the-host.md): Chat no longer asks for limits on their own (`GetAgentLimits` is gone). They are part of the one Chat state, and a launched Claude Code reports them through its status line again.

Date: 2026-12-10. This builds on [ADR-0012](./0012-chat-view-from-agent-transcripts.md) (Sigo reads what agents write and never drives them through a consumer login) and amends [ADR-0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md) (`QuotaWindowState`).

## Context

People open Claude Code, Codex, and Antigravity (`agy`) from the Create menu on each of their computers, and each vendor subscription caps them with rolling windows (a 5-hour session window and a weekly window). They want one place in Sigo that shows how much of each **Agent limit** is left.

Comparable products get these numbers by acting with the user's vendor login: Orca reads the Claude OAuth token from the macOS Keychain and calls Anthropic's usage endpoint, and starts `codex app-server` or calls the ChatGPT backend with the Codex login; t3code asks the Claude Agent SDK (`get_usage`) and `codex app-server`. Anthropic does not allow third-party products to use a Pro/Max login outside its own runtime, and OpenAI states that app-server authentication was never permitted for commercial or hosted services. Sigo is a commercial product, so it cannot take those paths.

## Decision

**Sigo shows only what the unmodified agent itself hands over on that environment.** Sigo never reads agent credentials, never calls a vendor usage endpoint, and never drives an agent through an SDK, app-server, or print mode with a subscription login to learn its limits. Each agent has one source:

- **Claude Code: its statusline input.** Claude Code passes `rate_limits.five_hour` and `rate_limits.seven_day` (`used_percentage`, `resets_at`) to the configured statusline command. Only `claude` processes that Sigo launches itself (Create menu preset, resume, Chat) get `--settings` with a Sigo `statusLine`. That command records the reading, then runs the user's own configured `statusLine` command with the same input and prints its output unchanged, so the user's status line looks the same. If recording fails, the user's command still runs. Sigo never writes `~/.claude/settings.json` or project settings.
- **Codex: its rollout files.** Codex writes `rate_limits` into the `token_count` events of its session rollouts. Sigo reads them the same way it reads transcripts (ADR-0012).
- **Antigravity: `agy -p /usage --output-format json`.** This runs the unmodified CLI in its own print mode, which Antigravity's terms allow, and it does not spend a model turn (agy 1.1.11 and later). Sigo runs it only when a view that shows Agent limits opens, at most once per environment every 5 minutes, and never on a background timer.
- **OpenCode and other agents:** not covered.

**Readings stay per environment and agent.** Each environment collects and serves its own readings. Clients list them by environment and never merge environments, because telling which ones share a vendor account would require reading credentials. A reading lives only on its environment: an offline computer shows `Computer offline`, not a cached number, and the Sigo service never stores readings.

**A reading carries when it was reported.** Claude Code and Codex report only after a turn on that environment, so the UI shows `Updated <time>`. An agent with no reading yet shows a hint to run it once in Sigo, and an agent that ran but reported no limits (for example Claude Code signed in with an API key) says so. A window whose `resets_at` has passed is shown as reset, because the vendor gave that time.

**One record serves the display and Bots.** ADR-0032's `QuotaWindowState(exhausted, resetsAt)` becomes a view of the environment's Agent limits: an agent is exhausted while any of its windows is at 100% and has not reset. A quota error from a Bot brain turn or a `Run` writes into the same record (used 100%, `resetsAt` when known), so the display and `Waiting` (`quota`) never disagree. ADR-0032's coalescing and wake timer are unchanged.

**No notifications.** Agent limits are shown passively. They never create Inbox rows or push notifications, because Inbox is for agents that need the person, and the agent's own interface already reports when a limit is reached.

## Considered Options

- **Call vendor usage endpoints with the user's login (Orca, t3code).** Fresh numbers without running a turn, but it uses consumer logins outside the vendors' runtimes, which Anthropic and OpenAI do not allow for a commercial product.
- **Write Sigo's `statusLine` into the user's global `~/.claude/settings.json` (Orca).** It would also cover `claude` started by hand, but every tool competes for that single key and it edits the user's global configuration. Limits are per account, so any one Sigo-launched session already refreshes the reading.
- **`claude -p "/usage"`.** It drives Claude headlessly with a subscription login, which Anthropic does not allow for third-party products.
- **Merge computers that share a vendor account.** It would need the vendor account identity, which only the credentials hold.

## Consequences

- Claude Code and Codex readings can be hours old. That is accepted: people mostly check limits right after using an agent, when the reading is fresh.
- Claude Code reports `rate_limits` only to Pro, Max, and Ultra subscribers, and only after the session's first API response.
- The Claude statusline wrapper sits on every Sigo-launched Claude session. It must pass the user's status line through byte for byte, keep within Claude Code's debounce, and fail open.
- Each source is a vendor-internal format that can change without notice. Missing or unknown fields mean "no reading", never an error.
- Before shipping each source, re-check that vendor's current terms; they change.
