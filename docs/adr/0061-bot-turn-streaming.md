---
status: accepted
---

# Bot Turns Stream Append-Only Deltas Derived from the Durable Live Generation

> Amended 2027-01-01 by [ADR-0133](./0133-a-bot-is-a-personal-agent-with-hands.md): the text of a subscription CLI is shown as it is written. Claude Code does since SIGO-1579 and Codex since SIGO-1585; Antigravity does not yet.

Date: 2026-12-11. Decided by the owner.

Bot replies appeared only when a Bot turn settled, although most of a streaming path already existed. Four things broke it: the Claude and Codex coding plan CLIs were started without token deltas (`claude --print` without `--include-partial-messages`, `codex exec --json` parsed only at `item.completed`); every `turn_delta` resent the whole reply so far; `tool` events were dropped in `bot-service`; and clients rendered replies as plain text. Bot Chat also had no Stop. We make every Bot turn stream its **Live reply** to every device, with one source of truth and no new infrastructure.

## Decision

- **One source: pi-durable's live generation.** pi-durable already commits the growing partial to `pi.live` at most every 100 ms, durably and incrementally, tagged with its `attempt`. `bot-service` derives deltas from it: when the new text extends the previous text it emits the appended suffix; otherwise (a retried attempt) it emits `part_reset` followed by the new text. There is no second tap on the provider stream, no coalescing in Companion, and no extra checkpoint in `bots.sqlite`; the client's smooth reveal hides the 100 ms cadence.
- **Parts, durable and ephemeral events.** A Bot turn's reply is an ordered list of parts (`text`, `activity`, `status`). Durable part events (`part_started`, `part_completed`) carry a whole part. The final `part_completed` snapshot is authoritative and replaces whatever the client accumulated. Per SIGO-667, the following `turn_finished` carries the terminal status and uses the same turn ID. The ephemeral `part_delta { turnId, partId, offset, delta }` carries only appended text. A client applies a delta only when `offset` equals the part's current length (UTF-16 code units) and otherwise refetches the snapshot; it never repairs a stream locally.
- **Snapshot then live on every (re)connect.** `/api/bots/stream` opens with a snapshot that includes the active turn's parts, then forwards live events. A device that joins mid-turn, reloads, or reconnects catches up from the snapshot and continues streaming. The transport stays the long-lived NDJSON response over the existing relayed request tunnel; deltas keep it small, so moving to the ADR-0038 stream tunnel is not needed for this.
- **One major version for Bot conversations.** `/api/bots/get` and `/api/bots/stream` select a protocol version on each request. Companion rejects an omitted or unsupported version with `409 bot_conversation_version_mismatch` before opening the conversation. It echoes the accepted version in the detail response and the first stream snapshot. Clients verify it before parsing conversation fields. Sealed read snapshots and archive pages carry the same major version inside their authenticated plaintext. Their version can be checked without waking the Computer, and archive page identifiers are scoped to that version. Version 2 requires reply `parts`. A version mismatch, malformed response, connection failure, and confirmed missing Bot have distinct client states.
- **`assistant_message` holds parts.** The persisted reply is `parts`, not a single `text`. Existing rows are migrated; there is no dual format.
- **The E2E boundary does not move.** Live replies travel Companion to device inside the end-to-end tunnel only. Encrypted read snapshots and archives are still uploaded only after a turn settles and never carry a Live reply ([ADR-0030](./0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md)).
- **Recovery.** When Companion restarts with a turn still `running`, reconciliation reads the partial reply from `pi.live`, keeps it, and ends the turn `interrupted` with its `Error` card ([ADR-0057](./0057-bots-answer-only-with-a-real-model.md)).
- **Stop is a command, not a disconnect.** A client disconnecting never ends a turn. Stop cancels the provider request, keeps the partial reply and ends the turn as `stopped`.
- **API model deltas.** The Host daemon requests streaming from Anthropic Messages and OpenAI-compatible endpoints. Each SSE text delta reaches the Bot conversation as it arrives. Tool calls wait for the completed answer. Endpoints that send a single JSON response publish one block.
- **Subscription CLI isolation (SIGO-1387).** [ADR-0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md) supersedes the original CLI streaming decision. Claude still emits partial messages, and the adapter deduplicates the final assistant block. The text of Antigravity stays private while the process runs, so that an unexpected tool event can discard the answer before any device sees it. Claude Code and Codex show it, under the rules in ADR-0032.
- **Shown text is never taken back (SIGO-1579).** The Runtime saves text in `bot_turns.shown_text` before it sends it, at most every 100 ms. When a turn fails, is stopped or is cut off by the end of the Runtime, that text becomes its `assistant_message`. When the agent used a tool that it may not use, the part has the kind `withdrawn` instead of `text`. `part_reset` follows text that was moved into the conversation while its turn goes on. A reply that an API model wrote before a tool call still gives way to its last step.
- **Bot output is untrusted.** Rendered Markdown never renders raw HTML, allows only `https`, `http`, and `mailto` links, and loads no remote images by default.

## Considered Options

- **Tap provider deltas directly in `pi-brain-adapter`.** Rejected: it duplicates `pi.live`, and correlating generations, attempts, and retries outside pi-durable re-implements what it already records.
- **Lower `partialIntervalMs` or coalesce at ~33 ms in Companion.** Rejected: client-side pacing makes a finer cadence invisible while costing more commits and frames.
- **Adopt the Vercel AI SDK UI message stream and `resumable-stream`.** Rejected: our stream is NDJSON inside an E2E relay tunnel with an existing typed contract, and resumption belongs to Companion, not a cloud Redis that would see plaintext. We borrow the part semantics only.
- **Per-event sequence numbers.** Rejected in favor of `offset`, which validates itself and makes duplicate deltas idempotent.
- **Move the Bot stream to the ADR-0038 stream tunnel now.** Deferred: the 4 KiB cap applies to request bodies, the long response already pushes, and append-only deltas keep traffic small.
