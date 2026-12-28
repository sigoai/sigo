---
status: accepted
---

# One Secure Channel per Device and Environment

Date: 2026-12-13. Decided by the agent on delegation from the owner under the brief "best possible user experience, no legacy constraints, no technical debt, large changes welcome, security first", and accepted by the owner. Supersedes the per-request tunnel model of [ADR-0002](./0002-accounts-and-relay-replace-invites.md) item 4 and the transport sections of [ADR-0028](./0028-local-terminal-presentation.md) and [ADR-0038](./0038-files-context-and-files-channel.md); amends [ADR-0040](./0040-separate-api-and-relay-origins.md) (Relay admission) and [ADR-0054](./0054-offline-inbox-metadata-cache-and-terminal-byte-boundary.md) (extends the metadata snapshot to every client).

## Context

Opening a remote Computer feels slow. Every `/api/*` call opens its own end-to-end encrypted tunnel: a new browser WebSocket, a new Host daemon dial-back WebSocket, an HPKE handshake, and about four D1 reads (JWKS and link state in the Worker, link state again in the Durable Object for each socket), with Durable Object admission serialized by `blockConcurrencyWhile` around those reads. Every proof-bearing call costs a second serial tunnel for `/api/challenge`. A new tab or a mobile cold start re-joins through challenge, connect, and possibly grant before the first real request, behind a shared `/api/protocol/hello` gate. Seven long-lived streams each pay the full tunnel cost. Web polls layouts alongside its watch, and Mobile polls layouts and terminal previews. Mobile keeps an offline Inbox metadata cache. The [local benchmark](../research/relay-latency.md) recorded one first screen per scenario, including 181 ms through Relay with first-time device enrollment, 61 ms through Relay with the same device key, and 33 ms on the first local direct connection. These transport measurements exclude rendering and network distance.

Comparable products converged on the opposite shape. t3code, Paseo, opencode, and happy keep one long-lived authenticated connection per peer, handshake once, multiplex every call and stream on it, resume from cursors, and paint from a saved snapshot before the network answers. One comparable product shipped our per-request model first and replaced it. Superset still dials per request but batches calls, never reads a database on the hot path, and has no end-to-end encryption.

## Decision

### Experience targets

Measure protocol round trips separately from screen rendering. A Trusted device with a usable certificate can start an allowed subscription in one client-to-host round trip after carrier connection. First-time enrollment, certificate refresh, and a depleted host socket pool have separate measurements.

- Measure Offline snapshot paint from Computer open intent, with a p95 under 100 ms in the controlled CI fixture.
- Measure live paint and first terminal frame from the corresponding user intent, including Host daemon work, transfer, and client rendering. Record time to terminal control separately. Set the wall-clock gates from the baseline and the first integrated slice.
- Switching to an already-live, pre-warmed Computer introduces no connection phase. During recovery, retain any available rendered view and confirm live state before clearing its stale marker. A valid cursor for an unchanged topic avoids a snapshot-sized transfer.

### Security envelope (unchanged or stricter)

- The Relay stays zero-knowledge: it routes ciphertext and never stores product data. The Host daemon remains the only source of truth. We reject keeping encrypted copies in the Relay (happy, omnara): it adds a second store to secure for a benefit the Offline snapshot already gives.
- End-to-end encryption, environment key pinning, and environment-decided device trust stay. Revoking a device closes its Secure channels at once.
- An `AccountSession` is still never an `AccessSession`; first access still requires a single-use `BootstrapGrant` or an `AddDeviceTicket`.

### Secure channel

- **One per app instance and environment.** All requests, subscriptions, terminal records, files, conversations, and Bot traffic to an environment are multiplexed streams inside one Secure channel. Nothing opens a socket of its own. The per-request tunnel, `/api/challenge` on the relay path, the shared hello gate, and their client and host code are deleted, not kept as a fallback.
- **Layers.** A carrier moves bytes (Relay WebSocket now; loopback WebSocket and Desktop `MessagePort` for the Local workbench; direct paths later). A security layer authenticates and encrypts. A multiplexer carries streams. The Local workbench uses the same multiplexer over loopback with the Local owner credential in place of the security layer, so local and remote share one client data path.
- **Handshake: one round trip, device proven in the first flight.** The pattern is Noise NK on the WebCrypto suite already in use (P-256 ECDH, HKDF-SHA-256, AES-GCM), so non-extractable device keys and every platform keep working without new crypto dependencies:
  - Each environment holds a static channel key, published as a certificate signed by its pinned identity key, with an expiry, through the Account environment list. Devices cache it. A stale certificate gets a signed replacement and one retry.
  - The first client message carries its device key and an ECDSA proof bound to the handshake transcript, protocol version, and target Environment. Define the signed transcript boundary and canonical encodings before implementation.
  - Only Trusted devices can request early data. Use an explicit allowlist of bounded reads and subscription intents that tolerate replay, including repeated subscription setup. The Host daemon can send the initial results in transport frames immediately after its handshake reply, with no additional client round trip. Bound the handshake payload independently of snapshot size.
  - Fetch a `BootstrapGrant` in parallel with carrier connection when needed. Redeem it or an `AddDeviceTicket` only after the Host daemon receives an authenticated transport message proving the client received its handshake reply. Preserve single-use redemption and the verification-code commitment against substitution.
- **Access session bound to the channel.** The Environment verifies device trust during channel admission. A Trusted device's Access session ends on channel close or revocation. An untrusted device can enroll and check only its own approval status. Approval and denial require a Local owner or a Trusted device with the existing approval authority. Long-lived channels rekey on a schedule without dropping streams.
- **Multiplexing.** Streams have per-stream credit flow control and priorities: control and requests, then terminal input and the focused terminal, then metadata subscriptions, then background terminals, then bulk files and history. Large messages are chunked so a file transfer never delays a keystroke.
- **Compression.** Snapshots, history pages, and file content of 1 KiB or more are compressed per message without shared context, inside the encryption. Terminal input and records are never compressed, to avoid compression side channels.
- **One owner per device runtime.** Web and Desktop hold Secure channels in a `SharedWorker`, so every tab shares them and crypto stays off the main thread; Mobile holds them in one channel manager.
- **Pre-warming.** At launch the client opens the routed Computer first. Up to four additional Computers share a budget for recent use, pointer and focus intent, and notification pre-warming. Pre-warmed channels subscribe only to light metadata. On Mobile, reuse a backgrounded channel for up to 30 s when the OS permits. Bound idle lifetime on the Host daemon when Mobile is suspended. Probe on foregrounding and resume if the channel has closed. A notification starts connection before navigation completes.
- **Liveness.** Heartbeats every 15 s, dead after 30 s, and an immediate probe on `online` and visibility changes. Reconnects resume every stream from its cursor.

### Relay admission without steady-state D1 reads

- The Worker verifies the Account JWT against an isolate-local JWKS cache. Cold start and bounded, coalesced refreshes may fetch keys. A warm admission with a known key and a stored link uses no D1.
- Each `EnvironmentRelay` Durable Object keeps the link state in its storage. Apply generation-checked, idempotent updates from the API over `RelayControl`. An unlink succeeds after the Durable Object durably fences the old generation and disconnects its sockets. Retain that fence across restarts and retry failed control calls. Cold seeding and delayed updates must preserve newer state and fences.
- Keep remote reads and host dial-back outside `blockConcurrencyWhile`. Commit admissions and link fences in order so an admission cannot become active on a fenced generation.
- The Host daemon keeps a small pool of pre-dialed data sockets. A pool hit avoids dial-back. A pool miss uses a bounded set of concurrent dial-backs with a deadline and a retryable overload result. Measure the two paths separately. Relay forwards opaque frames with bounded buffering.

### Resumable subscriptions and Offline snapshots

- **One subscription contract for every live topic** (environment projection, layouts, Inbox, Bots, terminal catalog, files, conversations, terminal records). A cursor identifies the topic's generation and last applied sequence. A subscription sends the missing changes and a catch-up boundary, or a replacement snapshot and its cursor. The Host daemon closes the gap between snapshot and live changes. The client applies state and cursor together and discards late frames from superseded subscriptions. Keep replay bounded in bytes and entries. Layout changes and Mobile previews move to push.
- **Offline snapshots on every client**, isolated by Service origin, Account, and Environment. Use IndexedDB on Web and Desktop and encrypted SQLite on Mobile with its key in the platform keychain. Persist allowlisted display fields and their matching cursors together. Preserve the bounds and seven-day expiry of the existing Inbox metadata cache. Give each new topic a byte budget and expiry. Mobile and Desktop also keep bounded recent messages, with a total byte budget and expiry. Web keeps metadata only.
- Erase data under [ADR-0042](./0042-client-state-management.md) on sign-out, account switch, or receipt of an authoritative revocation. Propagate cleanup to every tab, stop reads and writes for the affected scope, and keep the scope closed until cleanup succeeds. An offline device can learn of a remote revocation only after reconnecting. The local expiry bounds offline readability in the meantime.
- **Terminal bytes stay out**, as [ADR-0054](./0054-offline-inbox-metadata-cache-and-terminal-byte-boundary.md) requires: terminal record cursors live only in memory, and a cold start never fabricates a terminal screen.
- A painted snapshot is always marked as not yet live until its subscription confirms, so stale data never looks current.

### Versioning and cutover

- Hard cut. The Relay path moves to `/v2`, and the handshake carries the channel protocol version. Before disabling v1, use the existing signed remote upgrade path for reachable older Host daemons. Verify against the previous shipped build that an authorized caller can upgrade and regain access to the same Computer with its pin, trust, and settings intact. Migrate the Host daemon's cross-Computer CLI peer and verify its existing authorization behavior before removing the tunnel it uses today.
- Coordinate the cut across Relay, Host daemon, Web, Desktop, Mobile, and CLI. Use version information available before the handshake to show `Update this computer` for a known incompatible host and distinguish it from an offline host. After v1 removal, an older host with no reachable updater gets explicit local update instructions. Verify activation failure and rollback during the cutover, and remove v1 in the same release train.

### Direct paths (second phase)

The carrier layer is designed for direct paths from the start. Mobile and Desktop gain LAN and Tailscale carriers that the host advertises inside the Secure channel and the client probes in the background, upgrading by opening a channel on the direct carrier and moving streams with their cursors, and falling back to the Relay on failure. Hosted Web cannot open mixed-content LAN sockets, so it waits for a WebRTC carrier.

## Considered Options

- **Keep per-request tunnels and make each cheaper** (Superset's shape: batching, cached auth, dial tickets): removes the D1 cost but still pays a WebSocket and a handshake per call and keeps end-to-end encryption expensive. Rejected.
- **Multiplex all clients over the single Host daemon control socket**: avoids host data sockets, but couples every client's backpressure and head-of-line blocking to one socket. Rejected in favor of one pooled data socket per client channel.
- **Noise IK with a device static DH key**: also one round trip, but needs a new device key type and re-registration of every trusted device. NK plus a signature by the existing device key gets the same latency with no re-pairing.
- **Store encrypted product data in the Relay**: rejected above.
- **Persist conversation content on Web too**: better offline reading, but browser storage is unencrypted at rest and often shared. Rejected for Web only.

## Consequences

- One protocol and one client path replace per-request tunnels, the challenge round trip, cookie-based Access sessions over the Relay, and every poll; the removed code outweighs the added code.
- The cutover includes the signed upgrade rehearsal, old-host update guidance, and migration of the cross-Computer CLI peer.
- `docs/domain-model.md` (Access invariants, `AccessSession` lifetime) and the Relay sections of ADR-0002, ADR-0028, ADR-0038, and ADR-0040 must be updated when this is accepted.
- Delivery order: baseline and protocol foundations, then a Trusted device's Web Inbox slice through Relay and a real Host daemon. The slice locks the subscription contract and proves resume and revocation before the full client migration. Rehearse signed updates and migrate the CLI before deleting v1. Expand subscriptions and remove polling, add Offline snapshots and pre-warming, then enforce the experience budgets. Direct carriers follow separately.
