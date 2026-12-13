---
status: accepted
---

# One Secure Channel per Device and Environment

Date: 2026-12-13. Decided by the agent on delegation from the owner under the brief "best possible user experience, no legacy constraints, no technical debt, large changes welcome, security first", and accepted by the owner. Supersedes the per-request tunnel model of [ADR-0002](./0002-accounts-and-relay-replace-invites.md) item 4 and the transport sections of [ADR-0028](./0028-local-terminal-presentation.md) and [ADR-0038](./0038-files-context-and-files-channel.md); amends [ADR-0040](./0040-separate-api-and-relay-origins.md) (Relay admission) and [ADR-0054](./0054-offline-inbox-metadata-cache-and-terminal-byte-boundary.md) (extends the metadata snapshot to every client).

## Context

Opening a remote Computer feels slow. Every `/api/*` call opens its own end-to-end encrypted tunnel: a new browser WebSocket, a new Host daemon dial-back WebSocket, an HPKE handshake, and about four D1 reads (JWKS and link state in the Worker, link state again in the Durable Object for each socket), with Durable Object admission serialized by `blockConcurrencyWhile` around those reads. Every proof-bearing call costs a second serial tunnel for `/api/challenge`. A new tab or a mobile cold start re-joins through challenge, connect, and possibly grant before the first real request, behind a shared `/api/protocol/hello` gate. Seven long-lived streams each pay the full tunnel cost; layout is still polled every 5 s beside its watch, and mobile polls layouts and terminal previews. Nothing is kept on the device, so every open starts cold. The local benchmark already shows a relay first screen of 181 ms against 33 ms direct with no network distance (`docs/research/relay-latency.md`); real round trips multiply that gap.

Comparable products converged on the opposite shape. t3code, Orca, Paseo, opencode, and happy keep one long-lived authenticated connection per peer, handshake once, multiplex every call and stream on it, resume from cursors, and paint from a saved snapshot before the network answers. Orca shipped our per-request model first and replaced it. Superset still dials per request but batches calls, never reads a database on the hot path, and has no end-to-end encryption.

## Decision

### Experience targets

These are acceptance gates, measured by a CI budget test against an isolated core and a local Relay, and shown in a development timing overlay:

- Opening a Computer the device has seen before paints its Offline snapshot in under 100 ms, with no spinner.
- Live state arrives within one client-to-host round trip after the carrier connects.
- Switching to a recently used online Computer shows live state with no wait, because its Secure channel is already open.
- A terminal shows its first frame within the carrier connect plus one round trip.
- Returning from background or a network drop resumes without a spinner and without re-fetching what the device already holds.

### Security envelope (unchanged or stricter)

- The Relay stays zero-knowledge: it routes ciphertext and never stores product data. The Host daemon remains the only source of truth. We reject keeping encrypted copies in the Relay (happy, omnara): it adds a second store to secure for a benefit the Offline snapshot already gives.
- End-to-end encryption, environment key pinning, and environment-decided device trust stay. Revoking a device closes its Secure channels at once.
- An `AccountSession` is still never an `AccessSession`; first access still requires a single-use `BootstrapGrant` or an `AddDeviceTicket`.

### Secure channel

- **One per app instance and environment.** All requests, subscriptions, terminal records, files, conversations, and Bot traffic to an environment are multiplexed streams inside one Secure channel. Nothing opens a socket of its own. The per-request tunnel, `/api/challenge` on the relay path, the shared hello gate, and their client and host code are deleted, not kept as a fallback.
- **Layers.** A carrier moves bytes (Relay WebSocket now; loopback WebSocket and Desktop `MessagePort` for the Local workbench; direct paths later). A security layer authenticates and encrypts. A multiplexer carries streams. The Local workbench uses the same multiplexer over loopback with the Local owner credential in place of the security layer, so local and remote share one client data path.
- **Handshake: one round trip, device proven in the first flight.** The pattern is Noise NK on the WebCrypto suite already in use (P-256 ECDH, HKDF-SHA-256, AES-GCM), so non-extractable device keys and every platform keep working without new crypto dependencies:
  - Each environment holds a static channel key, published as a certificate signed by its pinned identity key, with an expiry, through the Account environment list. Devices cache it. A stale certificate gets a signed replacement and one retry.
  - The first client message carries the protocol version, the device's public key with an ECDSA signature over the handshake hash, a `BootstrapGrant` when the device does not yet know itself trusted (fetched in parallel with the carrier connect), and the initial subscriptions.
  - The host's reply completes the handshake and already carries the first snapshots.
  - Early data in the first message is limited to idempotent subscribe and read operations, because it is replayable; a replayer cannot read the replies. Writes wait for the completed handshake.
- **Access session bound to the channel.** The environment verifies device trust once per handshake. The resulting Access session lives exactly as long as the channel: no cookie, no lease in `sessionStorage`, no 8-hour expiry, no per-request challenge. This is no weaker than today, where possession of the device key can always mint a new session. An untrusted device's channel opens in a pending state that allows only grant redemption and approval. Long-lived channels rekey on a schedule without dropping streams.
- **Multiplexing.** Streams have per-stream credit flow control and priorities: control and requests, then terminal input and the focused terminal, then metadata subscriptions, then background terminals, then bulk files and history. Large messages are chunked so a file transfer never delays a keystroke.
- **Compression.** Snapshots, history pages, and file content of 1 KiB or more are compressed per message without shared context, inside the encryption. Terminal input and records are never compressed, to avoid compression side channels.
- **One owner per device runtime.** Web and Desktop hold Secure channels in a `SharedWorker`, so every tab shares them and crypto stays off the main thread; Mobile holds them in one channel manager.
- **Pre-warming.** At launch the client opens channels to the routed Computer first, then up to four most recently used online Computers, subscribing only to light metadata; heavy streams open on demand. Pointer or focus intent on a Computer opens its channel early. Mobile keeps channels while foregrounded and for 30 s after backgrounding; tapping a notification opens the channel before navigation finishes.
- **Liveness.** Heartbeats every 15 s, dead after 30 s, and an immediate probe on `online` and visibility changes. Reconnects resume every stream from its cursor.

### Relay admission without database reads

- The Worker verifies the Account JWT against a JWKS cached in isolate memory, refreshed on an unknown `kid`, with no D1 read.
- Each `EnvironmentRelay` Durable Object keeps the environment's link state in its own storage, written through by the API over `RelayControl` on link, unlink, and key rotation. D1 is read only to seed a Durable Object that has no state yet.
- No `await` runs inside `blockConcurrencyWhile`; admission of one socket never waits for another.
- The Host daemon keeps a small pool of pre-dialed data sockets on its Durable Object, so a new client is spliced to a waiting host socket at once instead of waiting for a dial-back. The Durable Object forwards opaque frames and buffers only within the flow-control window.

### Resumable subscriptions and Offline snapshots

- **One subscription contract for every live topic** (environment projection, layouts, Inbox, Bots, terminal catalog, files, conversations, terminal records): subscribe with an optional cursor of generation and sequence; the host answers with either the changes since that cursor or a fresh snapshot when the cursor is outside its bounded replay window or the generation changed. Layouts move from full snapshots to changes. All polling is removed, including mobile layouts and terminal previews.
- **Offline snapshots on every client**, scoped per Account and environment and erased on sign-out and revocation under [ADR-0042](./0042-client-state-management.md): IndexedDB on Web and Desktop, encrypted SQLite on Mobile with its key in the platform keychain. They hold metadata topics and their cursors, so a cold start paints immediately and resumes with only the changes. Mobile and Desktop also keep a bounded window of recent conversation messages for recently opened conversations; Web keeps metadata only, because browser storage may be shared and is not encrypted at rest.
- **Terminal bytes stay out**, as [ADR-0054](./0054-offline-inbox-metadata-cache-and-terminal-byte-boundary.md) requires: terminal record cursors live only in memory, and a cold start never fabricates a terminal screen.
- A painted snapshot is always marked as not yet live until its subscription confirms, so stale data never looks current.

### Versioning and cutover

- Hard cut. The channel protocol version is part of the handshake and the Relay path moves to `/v2`. The Relay learns the host's protocol version at registration, so a client facing an older Host daemon is told before handshaking and shows `Update this computer` with the remote update entry. Relay, Host daemon, Web, Desktop, and Mobile switch together, and all v1 code is deleted in the same release train.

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
- Old Host daemons are unreachable remotely until updated; the update prompt and remote update entry are part of the cutover, not follow-ups.
- `docs/domain-model.md` (Access invariants, `AccessSession` lifetime) and the Relay sections of ADR-0002, ADR-0028, ADR-0038, and ADR-0040 must be updated when this is accepted.
- Delivery order: baseline timing and the CI budget test; the Secure channel with Relay v2, host termination, and client channel managers, migrating every route and deleting v1; the subscription contract and polling removal; Offline snapshots and pre-warming; direct carriers.
