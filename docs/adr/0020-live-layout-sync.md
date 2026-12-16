---
status: accepted
---

# Live Layout Sync: Driven by Core Document Events, Writes Still Version-CAS

Sigo's sidebar and main area previously polled `herdr-app` every 3 seconds. Because other clients on the same core (Herdr App, rodeo) also write that document, polling both delayed external edits and wasted document reads and repository projections when nothing changed.

## Decision

- **Subscribe first, fetch on event**: for each core, the environment subscribes via `events.subscribe` with `docs: ["herdr-app"]` (SIGO-196). Core's `doc` event carries only name and version; the environment follows up with `doc.get` and pushes the snapshot to clients over `/api/layout/watch` (NDJSON).
- **Initial snapshot on subscribe and reconnect**: core emits an initial notification on subscribe and on `missed`, and the environment re-reads on reconnect so changes made while offline are never missed. Push events include each Space's first-terminal placement and user home directory (without invoking Git) so auto-named Spaces use the same naming source as full reads, while repository projections refresh on the next read.
- **Deduplicate identical versions**: events triggered by Sigo's own writes or duplicate notifications at the same version are dropped so the UI never flickers back to a stale layout.
- **Writes unchanged**: writes continue using `doc.set` with version CAS. On `409`, clients replay still-valid intents against the latest snapshot; if the target vanished, the server returns `obsolete` without writing.
- **One endpoint for Web and Electron**: both consume Companion's `/api/layout/watch` (loopback directly or forwarded by Desktop's main process) with no separate sync channel.
- **Polling demoted to fallback**: queries retain a 5-second poll as a fallback for older environments (returning `404` on `/api/layout/watch`) and disconnect windows; when the watch stream is connected, updates do not depend on polling.

## Considered options

- **Connect clients directly to core**: relayed Web and Desktop do not hold core connections and would bypass Access and workbench APIs. Rejected.
- **Poll more frequently**: increases load and still delays external changes. Rejected.
- **Embed full document payloads in core events**: core events carry version only; having the environment fetch guarantees every subscriber observes the same CAS result without bloating event lines.
- **Client-side merge on events**: introduces a second authority that fights document CAS. Rejected.

## Consequences

- Each core gets one additional long-lived subscription, reconnecting with 250 ms–5 s exponential backoff on disconnect.
- `/api/layout/watch` is a long-lived stream that cleans up on session expiry, window close, or client abort. Layout documents are capped at 1 MiB; slow consumers are gated by stream backpressure while the shared hub retains only the latest snapshot rather than queuing history per window.
- Older Companions return `404` (falling back to polling); environments whose core lacks `documents.watch` or whose Companion has no shared hub return `501 watch_unavailable`. Both degrade real-time updates gracefully without bumping the protocol version.

## Addendum: Predicted Layout Edits

Pane drag-and-drop and renaming must feel instant even over Relay, where a write round trip can take 100-300 ms. Clients may therefore apply an intent locally before the server answers, using the same pure reducer the server uses (published from `contexts/layout` `/contract`), and show a temporary Workbench view alongside the authoritative query cache.

- **The server stays the only authority**: the query cache holds confirmed layout snapshots. A newer external snapshot supersedes the Workbench's preview. A rejected or `obsolete` edit removes its preview and shows a short notice. Pane moves also animate the rollback.
- **Predictions stay local**: the Workbench computes each preview with the shared reducer. The next watch version replaces a predicted move. A queued rename can keep its preview through confirmation of an earlier rename from the same Workbench.
- **Scope**: predictions apply only to intents whose reducer is shared through `/contract` (`move-pane` and `rename-pane`). Intents that need server-side effects, such as creating or ending terminals, keep waiting for the server.

Pane renames from one Workbench to the same core reach the server in submission order. The preview shows the queued edits together. A receipt or a watch event with the full expected CAS result confirms the local write and leaves later queued edits visible. A newer external version clears the queue's existing previews. Pending edits still go through the normal server CAS path.
