---
status: accepted
---

# OS-Managed Host Daemon and Resumable Worker Upgrades

Desktop currently runs the Environment service in an Electron utility process. Quitting or updating Desktop disconnects remote clients and interrupts Bots and routines on that Computer. A single process also couples failures and deployments across unrelated Environment capabilities. [ADR-0063](./0063-sigo-cli.md) defines the client and operations commands for the replacement.

## Process and lifetime

- **herdr-core** still owns PTYs, terminal lifecycle, and the core socket. Sigo connects to core through its existing interfaces and preserves the core selection and ownership rules from [ADR-0006](./0006-desktop-hosted-companion.md).
- **Host daemon supervisor** owns the Environment instance lock, the listening endpoint, worker startup and restart, version selection, health checks, and rollback. It stays resident across worker upgrades. The lock allows one supervisor per state directory.
- **Workers** isolate Access and Relay, terminal and related streams, runtime (Bots, routines, connectors, and model access), and the Workspace replica. Each worker can fail and restart independently. The Access worker remains the authority for device trust and sessions. One worker at a time owns each mutable store and the active Relay registration.
- **Desktop, Web, mobile, and the Sigo CLI** are clients of the same Environment service. This retains the single service and Local owner / Trusted device split from [ADR-0014](./0014-one-environment-service-per-computer.md). Desktop keeps window and other native shell duties. **Quit Sigo** closes Desktop, and **Go offline** stops the Host daemon. Desktop updates coordinate hiding and restoring the windows, selected tab, and layout under [ADR-0051](./0051-desktop-auto-update.md) while the daemon and core stay online.

macOS runs the supervisor as a LaunchAgent. Linux uses a `systemd --user` unit, with linger where service availability must outlast sign-out. Cloud environments run the same binary under systemd. v1 supports macOS and Linux on arm64 and x64. **The v1 Host daemon does not support Windows.**

Service registration includes the Service identity and a hash of the canonical state directory in its identifier. Separate state directories can therefore run independently, including development, staging, and production. Desktop and the CLI can install and connect to the same service. `sigo daemon run` runs in the foreground without registering anything and is the entry point for development, CI, and end-to-end tests. LaunchAgent binaries must already be signed before Desktop switches to OS-hosted operation (SIGO-711).

## Protocol and connection ownership

All four clients share versioned oRPC contracts with Zod v4 validation at context contract entry points. Native local connections use WebSocket over a Unix-domain socket with mode `0600`. Connecting to this socket conveys Local owner authority. A local browser uses a loopback gateway that authenticates the local browser session before forwarding. Remote Web and mobile use the Relay and the existing Access authorization flow. Desktop uses the same contract as Web through its local connection.

Both peers exchange `protocolVersion`, `appVersion`, and `features` in `hello`. They select their highest common protocol version and gate optional capabilities with features. An incompatible peer receives an explicit update instruction. There is no legacy protocol fallback. All streaming channels carry sequence numbers or offsets.

### Hello and feature flags

Each peer advertises a bounded list of supported positive integers in `protocolVersion`, its own build in `appVersion`, and optional capabilities in `features`. The reply carries the daemon's descriptor and the negotiated version and feature intersection. Application versions are diagnostic. Protocol integers determine compatibility. When the version sets are disjoint, the peer with the lower highest supported version needs an update. The reply identifies it with `update_client` or `update_daemon`.

The Local owner Unix WebSocket authenticates through the owner-only socket. Its first oRPC procedure is `hello`, and its negotiated state belongs to that socket. The browser loopback gateway and Relay carry the same descriptors and reply on `POST /api/protocol/hello`. Web, Desktop, and Mobile wait for this exchange before sending workbench procedures or attaching their stream transports. Concurrent operations on one logical connection share the exchange. Local owner cookie redemption and Relay tunnel establishment provide the transport authority for hello. Hello grants no AccessSession, device trust, proof, write permission, or replacement for the separate terminal record framing negotiation. The existing environment endpoint authorization applies to every procedure.

Register a feature name before using it on the wire. Use the negotiated intersection to decide whether to send a feature's request or use its response fields. Check the selected version as well when the feature requires a particular wire layout. Missing and unknown features are disabled. Use a new protocol integer when a change cannot coexist on the existing baseline. Keep advertising prior versions only while their full behavior remains supported. The first wire version uses an empty feature list. Clients stop on incompatibility and show the appropriate update action. Remote update initiation belongs to SIGO-698.

## Runtime store and worker upgrade

The supervisor selects executables from immutable version directories in a user-owned runtime store. Desktop's installer, Homebrew, and the standalone installer install a shim that resolves `current` in that store. `sigo update` is the single writer, including when an installer bootstraps the store. It verifies a signed release before staging it or changing `current`. If a local CLI finds an older daemon, it can trigger a hot upgrade. An incompatible remote daemon reports its version and how to request a remote update. Replacing Desktop cannot overwrite an executable in use by the daemon.

For a daemon upgrade, the supervisor starts the candidate workers while the old generation remains active. Candidates initialize and pass health checks without taking active writer or Relay ownership. At cutover the supervisor drains in-flight writes and transfers the exclusive writer and Relay roles before directing new connections to the candidate. The old workers drain their remaining connections. The previous runtime and the ability to route back to it are retained until activation succeeds. Failed health checks or activation preserve or restore the old version and record the rollback. Store migrations must preserve a viable rollback path during this window.

### Terminal stream handoff

The Host daemon owns terminal byte sequence numbers and bounded, per-stream resume ring buffers. `herdr-core` has no byte-offset resume API and requires no change. The stream worker serves clients from this state. For hot upgrades, the supervisor retains the bounded buffer, cursor, and live core output subscription across stream worker generations. The stable reader assigns each chunk its sequence once and continues appending during cutover. The new stream worker subscribes at the recorded cursor and uses the same buffer for replay and live output, so switching workers creates neither a second reader nor a gap between replay and live delivery. The old worker drains or closes its client streams after new routing takes effect. Terminal bytes stay in local memory.

Clients reconnect to the same logical stream with their last applied cursor, consume only later output, and keep their last rendered frame visible. If the cursor is outside the retained window or the stream has a new identity after a full daemon restart, the daemon returns a snapshot with a new cursor and the client applies later bytes once. During reconnect, clients queue input with bounded size and age and flush it in order when control is valid again. The client reports when a queue limit, expiry, or loss of control prevents delivery.

The authenticated session hello negotiates the session protocol. Terminal and Files channels retain their existing transport framing and negotiate resume independently in their first binary hello (terminal record revision 5 and Files revision 2). Terminal mounts identify a daemon-owned stream plus the applied byte offset. The daemon keeps up to 256 KiB per resumable mount and detaches its view for up to 30 seconds while continuing to drain the shared core stream. The client queues at most 16 KiB of newly typed input for ten seconds. A guarded take checks that the terminal instance is unchanged, control did not move while detached, and no other device currently holds it. A missing input receipt prevents automatic replay.

Files watches keep their previous subscription and its event sequence for up to 30 seconds, retaining the most recent 64 events within 256 KiB per subscription. When the cursor is outside that window, the client refreshes the affected watch from its current state. Inbox retains up to 64 projection checkpoints within 2 MiB, keyed by daemon-local generation and sequence. It sends the differences from the last complete checkpoint, or a fresh Inbox snapshot when that cursor has expired.

A worker switch may rebuild WebSocket connections. Acceptance requires recovery before the two-second reconnect grace period expires, with no reconnect notice and no missing or duplicate stream output. Verify the switch under terminal output and input, verify rollback with an unhealthy candidate, and verify that a runtime worker crash leaves terminal and Relay activity intact (SIGO-686 and SIGO-692).

## Desktop migration

The legacy Desktop utility process and the managed daemon use the same canonical state directory, with the same `companion.lock` for exclusive ownership. Desktop waits for a live legacy holder to release the lock through its normal shutdown. After acquiring that lock the managed daemon validates the existing Access database, Environment identity, and encrypted connector credentials in place. It publishes an owner-only completion receipt before serving. A failed check leaves the old files available and startup retries an incomplete adoption. The existing Account link, Bot stores, and Routine stores remain in the same state directory. Other in-memory state can be rebuilt.

Packaged macOS and Linux Desktop use the managed service. macOS packages carry the separately signed and notarized runtime from the same Developer ID team. Linux packages carry the compiled runtime. Desktop invokes `sigo daemon install` and attaches using the negotiated loopback contract. Its quit path releases local client resources while the native service keeps serving. Unpackaged Desktop supports an isolated `SIGO_DESKTOP_DAEMON_MODE=external` client mode for foreground acceptance, while Windows and unsigned macOS previews use the legacy Desktop utility process.

Desktop can seed an empty runtime store with its packaged executable so a first install does not depend on a separate CLI installation. The staging path publishes a complete immutable runtime and leaves an existing `current` untouched. This bootstrap is removed by SIGO-697 when the signed `sigo update` bootstrap is available.

This supersedes [ADR-0006](./0006-desktop-hosted-companion.md) for process hosting, background lifetime, and the foreground CLI entry point. It also supersedes [ADR-0014](./0014-one-environment-service-per-computer.md) for Desktop process lifecycle ownership and the local transport implementation. Context ownership and Access boundaries remain as documented there.

## Platform verification (SIGO-710)

The supervisor publishes the local listener by atomically renaming a symlink to the replacement generation's private socket after readiness. The retiring worker owns its generation's socket and drains its existing connections while clients connecting to the stable endpoint reach the replacement. The probe served 240 fresh connections per platform without errors across promotion on macOS and Linux, and an existing client received a reply from the old worker before draining. Health-check failures before promotion leave the stable path on the current worker. SIGO-692 verifies protocol health, stream resume, and rollback with the real workers. [SIGO-710 platform spike](../research/host-daemon-platform-spike.md)

Use a per-user LaunchAgent plist for v1. It can point directly at the signed runtime-store executable for every distribution channel, including a standalone CLI. `SMAppService` LaunchAgent registration requires an app bundle. The spike validated both plist layouts and ad hoc signatures offline. Live notification, Settings attribution, and registration with the distribution signature remain verification requirements for SIGO-685 and SIGO-711. [SIGO-710 platform spike](../research/host-daemon-platform-spike.md)

The LaunchAgent declares `sh.sigo.desktop` in `AssociatedBundleIdentifiers` so macOS can attribute the background item to a registered Desktop app from the same signing team. Verify the displayed name in System Settings in a disposable macOS login with and without Desktop installed. [Apple background helper guidance](https://developer.apple.com/documentation/servicemanagement/updating-helper-executables-from-earlier-versions-of-macos)
