---
status: accepted
---

# Host Daemon Recovery and Runtime Convergence

Date: 2026-12-13. Decided by the agent on delegation from the owner under the brief "no legacy constraints, no technical debt, large changes are fine, follow best practice", and accepted by the owner.

Desktop 0.1.9 opened a blank window on a Computer whose runtime store still selected 0.1.7. The 0.1.7 Host daemon failed connector vault validation on a WAL database without sidecar files, exited, and was restarted by launchd more than 1,600 times. Three gaps combined:

1. **Runtime skew could not heal.** The installer bootstrap only seeded an empty runtime store and left an existing `current` untouched. The other upgrade path required a serving daemon to confirm the candidate, so an older runtime that could not start stayed selected forever.
2. **One capability took down the service.** A connector credential check, which only matters to connectors, made the whole Host daemon exit. launchd restarted it without backoff and no client could see why.
3. **Clients waited without bound.** Desktop loaded the workbench only after the daemon served, so the window stayed blank with no explanation or recovery action.

This ADR amends [ADR-0062](./0062-os-managed-host-daemon.md) for runtime store selection, startup failure handling, and the Desktop migration.

## Decision

### Runtime convergence

- **An installer never leaves the store on an older runtime than it ships.** `sigo update --bootstrap` installs the release the running executable carries unless the store already selects the same or a newer version. A missing or broken selection, such as `current` pointing at a removed version directory, is repaired from the bundled release. Versions never move backwards.
- **Activation follows the daemon's actual state.** When a CLI-hosted daemon serves, the candidate is activated through the existing pending-candidate confirmation. When no daemon serves, or the daemon exits or restarts while confirming, the updater selects the candidate directly; the next start, or the supervisor's runtime store watch, runs it. A daemon that serves and rejects the candidate keeps the previous release.
- Every distribution channel (Desktop, the standalone installer, the cloud image) uses this same path, so a channel's release is a floor for the Computer's runtime.

Amended 2026-12-19, after Desktop 0.1.24 kept talking to a 0.1.20 Host daemon whose terminal streams it could not use:

- **Selecting a runtime reaches the process.** Service definitions launch `<runtime store>/current/sigo`, never a version directory, so every start runs the selected release. `sigo daemon install` and every activation rewrite a definition that differs from the one the release renders.
- **Only the service manager replaces a supervised daemon.** launchd and systemd kill the processes a stopped job leaves behind and do not restart a job that exited successfully, so a planned handoff cannot replace a daemon they supervise. When the service runs the serving daemon, activation restarts the service. Terminals continue in `herdr-core` and clients reconnect. The detached cutover helper leads its own process group so it outlives the daemon that spawned it.
- **A daemon that cannot hand off is replaced cold.** A detached daemon that does not implement `PrepareRestart` is stopped and the candidate started in its place, with the usual health check and rollback.
- **An install converges a stale daemon.** When the store already selects the release, `sigo update --bootstrap` and archive installs still replace a serving daemon on an older release, including one too old to answer the hello.
- **Desktop upgrades an older serving daemon.** When the managed daemon reports an older release than Desktop bundles, Desktop runs its install once per launch. A failed upgrade keeps the previous release serving and is not retried until the next launch. [ADR-0101](./0101-one-os-managed-daemon-that-follows-desktop.md) extends this to every older daemon in the installed state directory and says when a running Bot turn delays it.

### Startup never blocks a client

- **Desktop never shows a blank window.** A window shows the loading shape for one second, then what the service does or needs, with the action that helps, until the service serves ([ADR-0101](./0101-one-os-managed-daemon-that-follows-desktop.md)). The workbench then loads in place.
- **The supervisor always comes up.** Startup validation of one capability's stores belongs to that capability's worker. A failure degrades that capability instead of ending the process. `hello` and status report degraded capabilities with a stable code and a recovery action so every client can explain them.
- **Connector credentials that cannot be decrypted are quarantined, not fatal.** The affected connections are marked as needing reauthorization. Their rows and the vault key are kept unchanged so a restored key can recover them. Connectors keep working for every other connection.
- **Crash loops are bounded and visible.** The daemon records each startup failure (version, stable code, consecutive count, first and last time) in an owner-only health file in the state directory, classifies its exit status, and backs off. The service definition throttles restarts. Logs are structured and repeated failures are counted instead of repeated. `sigo doctor` reports runtime skew, broken selections, crash loops, and degraded capabilities.

### Remove the legacy host

- The Electron utility process host and the one-time Desktop state adoption are removed. Packaged Desktop on macOS and Linux always uses the managed service. Windows Desktop is a client of other Computers and does not host a local Computer until the Host daemon supports Windows.
- Persistent store changes run through versioned store migrations that the updater rehearses on a copy before activating a release, with the previous release retained for rollback. SQLite stores open through one helper that keeps validation connections read-write with `query_only`, because a read-only connection cannot recreate WAL sidecar files.
- Amended 2026-12-25 (SIGO-1157): the migration ledger records the sha256 of each applied migration, and every open compares version, name and checksum with the build. Migration drift stops only its own namespace, with a next step, and does not fail the updater's rehearsal: the drift is already on the computer, and refusing the update would also refuse the release that repairs it (P1). Versions newer than the build are accepted, because rollback runs the previous release on the live stores. Published migrations are locked in `crates/sigo-store/migrations.lock`; see [the storage dictionary](../agents/storage-dictionary.md#migration-ledger).

### Release gates

- The bundled runtime's version must equal the Desktop version at packaging time.
- An upgrade matrix verifies a new Desktop against real state and runtime stores from earlier releases, including a WAL database without sidecars, an older selected runtime, a crash-looping daemon, and an undecryptable connector record. The window must show the workbench or This computer Settings within the grace period, and the service must serve after recovery.

## Delivery order

1. Runtime convergence in `sigo update --bootstrap` and the Desktop grace period with This computer Settings. This releases Computers already stuck on an older runtime.
2. Supervisor and worker isolation of startup validation, connector quarantine, the health file, exit classification, restart throttling, and `sigo doctor` checks.
3. Removal of the legacy host and adoption, the store migration framework with the SQLite helper and its lint rule, and the upgrade matrix gate.

## Consequences

- A Computer recovers from a failed runtime by installing or launching any newer Desktop, without a terminal.
- ADR-0062's statement that installer staging leaves an existing `current` untouched no longer applies.
- Windows Desktop loses local Computer hosting until the Host daemon supports Windows.
