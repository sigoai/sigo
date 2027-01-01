---
status: accepted
---

# Offline Inbox Metadata Cache and Terminal Byte Boundary

Date: 2026-12-10. This builds on [ADR-0012](./0012-chat-view-from-agent-transcripts.md), [ADR-0039](./0039-files-client-stack-and-file-pane-layout.md) (metadata-only offline snapshots without content persistence), [ADR-0042](./0042-client-state-management.md) (client state scopes and fail-closed erasure), and [Design Decision 0110](../design/decisions/0110-ios-boundary-states-closure.md).

## Context

When a mobile user cold-starts Sigo while one of their Computers is offline, `AccountInboxStore` previously had no in-memory snapshot for that Computer. The `Inbox` tab could only render an unreachable banner with `"No previous Inbox state available"`, leaving the user unable to see which agents had been waiting or running before the Computer went offline (`IOSStateOffline`).

At the same time, earlier legacy deviation notes conflated two very different kinds of state:

1. **Inbox metadata**: lightweight status rows showing which agents exist, their last state, project folder basename, and Computer name.
2. **Terminal screen bytes and scrollback**: raw PTY output that may contain source code, command arguments, environment variables, or credentials.

Persisting terminal screen bytes on a phone or uploading them to the cloud would violate `herdr-core`'s ownership of terminal state, expand the sensitive-data blast radius on mobile devices, and present stale terminal screens that look deceptively live after a cold start.

## Decision

### 1. Terminal screen bytes remain owned solely by `herdr-core` and are never persisted

- Terminal screen bytes, VT frames, and scrollback history are owned exclusively by `herdr-core` and are **never** persisted to mobile disk (SQLite, SecureStore, filesystem) or uploaded to Sigo Cloud.
- While a terminal view is already open in memory and its connection drops, Mobile retains only the in-memory last frame (dimmed behind the reconnect banner) so the user can inspect context while reconnecting.
- On cold start, restoring a terminal link to an offline Computer must not fabricate or replay persisted terminal output; it renders the disconnect banner and an honest `No terminal frame yet` empty state.

### 2. Cold-start offline Inbox readability uses a sanitized on-device metadata cache behind an abstract cache port

- `AccountInboxStore<T>` accepts an optional `InboxSnapshotCache<T>` port (`load`, `save`, `remove`):
  - On `sync(computers)`, when a Computer is offline and has no in-memory snapshot yet (and is not refused), the store attempts to hydrate `last known state` from the cache port.
  - When a live online Inbox snapshot arrives, the store writes the sanitized snapshot back through the cache port, overwriting any prior cached copy.
  - When a Computer is removed from the account's Computer list during `sync()`, the store deletes that Computer's cached snapshot.
  - Disposing or unmounting `AccountInboxStore` (`dispose()`) stops subscriptions without invoking `cache.remove()`, preserving cold-start caches across app restarts and view remounts.
- Mobile implements this port over Expo SQLite KV Store (`expo-sqlite/kv-store`) with strict sanitization, bounded storage, and expiry:
  - **Strict display-field allowlist**: persist only `{ savedAt, entries }`, where each entry keeps only `reference`, `createdAt`, `group`, `state`, `title` (truncated to at most 120 characters), `agent`, `kind`, `cwd` (**folder basename only**, stripping full directory paths), `progress`, `since`, `turn`, `parent`, `detached`, and `mark`.
  - **Explicit exclusions**: never persist `message` (prompt body), `request` payloads, `handoff`, `fallback` terminal lists, full filesystem paths, or any terminal screen bytes. On hydration, `message` and `request` are `null`, and `fallback` is `null`.
  - **Capacity limits**: at most **50 entries** and **32 KiB** (32,768 UTF-8 bytes) serialized per Computer. When either limit is exceeded, evict the oldest `idle` entries first (lowest `since ?? createdAt ?? 0`), then the oldest remaining entries until within both limits.
  - **Read validation and TTL**: every read validates JSON against a strict Zod schema (rejecting unknown keys or full paths containing path separators) and enforces a **7-day TTL**. Expired, oversized, or corrupted records are immediately discarded and deleted from storage.
- Abstracting persistence behind `InboxSnapshotCache<T>` lets future work layer an end-to-end encrypted cloud `PresenceSnapshot` source underneath the same port without changing `AccountInboxStore` or Inbox UI components.

### 3. Strict `(serviceOrigin, environmentId)` isolation and fail-closed erasure

- Cache keys are isolated per normalized `Service` origin and `Environment` ID: `sigo.inbox-snapshot.v1.<encoded serviceOrigin>:<encoded environmentId>` (using `remoteAccessStorageKey`).
- Reads and writes are gated by the mobile access-scope coordinator (`mobileAccess`) so closed scopes reject cache hydration and in-flight writes drain or abort before erasure completes.
- Scoped cleanup is registered directly in `mobileAccess`'s fail-closed erasure path:
  - Account sign-out, account deletion, account switch, or session 401 (`clearMobileService`) removes all `sigo.inbox-snapshot.v1.*` entries for that `Service`.
  - Single-Computer revocation (`AccessRefused` -> `clearMobileEnvironment`) removes **only** that `(serviceOrigin, environmentId)` entry without affecting other trusted Computers under the same account or other Services.
  - If SQLite deletion throws, the error propagates so `mobileAccess` keeps the scope fence closed and retries erasure on re-authorization or next launch before reopening access.
- Offline Inbox rows render strictly as dimmed `last known state` metadata (hiding prompt bodies, status tags, attention rings, unread bold, and live status dots).
- Changed on 2026-12-31: such a row opens its terminal. The page says that the computer is offline, or that the phone has no connection, and keeps what is typed. It shows no terminal bytes and no conversation from an earlier start (section 1), and nothing is sent from it. Marks and quick replies stay closed until the computer answers.

### 4. The account and its computers, for a start without the Service

Added on 2026-12-31. The rows of section 2 could not be shown when the Service did not answer at a cold start, because the phone did not know who was signed in and which computers there are.

- Mobile keeps one record with the last Account session answer (`user` and `expiresAt`, never the bearer) and the last list of computers without their channel key certificates. It is in the encrypted `sigo-offline-snapshots.db`, topic `account`, at most 256 KiB, written at most once a minute after the Service sent the list.
- The record is keyed by the SHA-256 receipt of the stored bearer. A session that takes its place never reads it. It ends after seven days, or with the session itself.
- It is shown until the Service answers. The answer replaces it, also when the answer is that nobody is signed in. The list of computers is asked for every 10 seconds, so an ended session is found as soon as the Service can be reached.
- `clearMobileService` erases it with everything else of that Service.

## Considered Options

- **Persist last terminal VT frames locally on the phone.** Would show screen output after cold start, but violates `herdr-core` authority, risks storing sensitive terminal output on disk, and misleads users with stale terminal screens.
- **Implement cloud-side encrypted `PresenceSnapshot` sync immediately.** Would enable cross-device cold-start snapshots even for Computers never opened on this phone, but requires new cloud storage, key-sync plumbing, and server contracts beyond closing `IOSStateOffline`. Keeping `InboxSnapshotCache<T>` as an abstract port preserves that upgrade path cleanly.
- **Store unsanitized `TerminalInbox` JSON in device preferences (`retention: "device"`).** Simpler, but leaks prompt text (`message`), full host paths (`cwd`), and request payloads onto disk and would survive sign-out or device revocation.

## Consequences

- Cold-starting Mobile against a previously connected offline Computer now displays its `last known state` rows alongside the unreachable banner, while a never-connected Computer or an expired (>7-day) cache honestly reports that no previous Inbox state is available.
- Offline rows never leak terminal bytes, prompt text, or full directory paths onto mobile disk, and all cached metadata is registered in [storage-dictionary.md](../agents/storage-dictionary.md) under scope-level retention.
- Future cloud `PresenceSnapshot` sync can be layered behind `InboxSnapshotCache<T>` without refactoring `AccountInboxStore` or Mobile UI screens.
