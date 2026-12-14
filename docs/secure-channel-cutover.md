# Secure channel cutover

[ADR-0066](./adr/0066-one-secure-channel-per-device-and-environment.md) moves Relay access to v2. Keep the previous signed remote updater reachable during the migration window. End that window only after the upgrade and rollback rehearsal and after each remote-only Computer has a verified v2 connection or a separate maintenance path.

## Version combinations during the window

| Caller       | Destination supervisor                 | Recovery                                                                                                                                                                                |
| ------------ | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Previous CLI | Previous release                       | The trusted CLI can request the signed update through v1 while the coexistence Relay accepts it. Both Computers must allow remote writes.                                               |
| Previous CLI | Previous supervisor with new workers   | Worker version reports can show the candidate version, while Relay still serves v1. Replace and restart the supervisor.                                                                 |
| v2 CLI       | v2 supervisor                          | Device trust and the existing Account link are reused. Confirm `sigo computer connect`, read the Terminal, and compare its actual PTY identity and observed input.                      |
| v2 CLI       | Proven serving v1 registration         | `Update this computer` gives local update and Host daemon restart instructions. During coexistence an authorized operator can use a previous trusted CLI and the signed remote updater. |
| v2 CLI       | No serving registration                | Report the Computer offline and wait for it to come online.                                                                                                                             |
| v2 CLI       | Channel identity or version unverified | Wait for the Computer to finish connecting and retry. Treat a missing or invalid key certificate as insufficient evidence of the running protocol.                                      |

After the hard cut, any assessment of a previously observed protocol must come from authenticated registration evidence bound to the current link generation. A certificate, application version, or failed dial on its own does not prove current protocol support. See [ADR-0062](./adr/0062-os-managed-host-daemon.md) for the difference between worker promotion and supervisor replacement.

## Release sequence

1. Rehearse both outcomes in an isolated guest. Start with the previous official artifact and the production release public key. Approve the old CLI Computer and a separate client before updating. Supply a release-signed candidate through the private feed described below.
2. Deploy the coexistence Relay and API with v1 remote updates and v2 admission. For the official deployment, use the existing migrations, Relay, API, and Web release order. Self-hosted operators must deploy the corresponding coexistence bundle before changing their clients or removing v1.
3. During the window, have each authorized operator request the signed update with the previous trusted CLI. The update acknowledgement means the Host daemon accepted the request. Confirm the outcome from its runtime store and logs. A 0.1.9 supervisor rejects worker promotion when the Replica migration plan differs from its own. The signed downloader keeps the verified version directory, and the existing runtime remains selected.
4. Replace the supervisor once, under the same service user, Service origin and state directory. If worker promotion selected the candidate, run `sigo daemon restart`. If the previous supervisor declined promotion, verify the staged binary against the release manifest, run `sigo daemon stop`, invoke the verified binary with `update --bootstrap`, and run `sigo daemon start`. The managed launcher uses the selected runtime and migrates an older version-pinned service definition when necessary. For a foreground daemon, stop the old process and launch the selected executable with `sigo daemon run` after any required bootstrap. Keep herdr-core running and verify that both a v2 client and v2 CLI reconnect.
5. Record each remote-only Computer's owner, previous and selected versions, supervisor replacement, actual v2 connection, and independent recovery path. A remote signed worker update alone leaves an old supervisor serving v1. Any Computer without a verified v2 connection or separate way to replace its supervisor blocks removal of its only maintenance path.
6. Only after the rehearsal and inventory pass, deploy the hard cut in the same release train. Keep the compatible coexistence deployment available as a rollback artifact for that window. Official operators use their approved release rollback and self-hosted operators restore their saved coexistence image or bundle. Review link fences and database migrations before restoring any deployed component.

A failed activation before worker publication leaves the previous runtime selected. Verify the failure through Host daemon logs and an actual read or terminal observation through the original trusted connection. An unsuccessful supervisor replacement after worker selection calls for local service recovery with an approved runtime and the preserved state store. The signed updater refuses downgrades. If an operator needs to restore a retained runtime, follow the deployment-specific recovery procedure while the service is stopped. Preserve the Account link, Access database, identity key, and herdr-core socket throughout.

Before supervisor replacement, allow the Workspace outbox to settle and take a consistent backup of the stopped Host daemon's state directory, including the Replica database and its SQLite sidecars. Keep that backup private. Migration v4 adds a snapshot flag with a default, so the 0.1.9 Replica's column-specific SQL can still read and write the older columns. The test-key drill verified that 0.1.9 reopened the migrated Replica in a fixture without queued mutations. New mutation or projection payloads still require their own compatibility check. Preserve the post-upgrade database before attempting to revert. Reconcile outstanding mutations against the Service and any subsequent trust changes before choosing a backup to restore. Do not replay uncertain writes or use an earlier trust backup to undo a later revocation.

## Rehearsal entry point

Run the legacy case in the archived coexistence checkout at `ede2ad0f` with that revision's built API, Relay and packed self-host Workers. The hard-cut Worker returns 404 for the retired upgrade routes.

Use Linux arm64 for the original 0.1.9 package and an arm64 candidate. Verify both executables against their signed manifests before launch. Obtain the candidate and signed single-target envelope through an authorized private signing process. A production tag or release dispatch for the rehearsal would invoke the production publish workflow.

Prepare the disposable Linux guest with Node, pnpm, a dependency-installed checkout, built API and Relay Workers, and the pinned isolated `hc` executable. During the rehearsal, disable guest egress and map `updates.sigo.sh` to guest loopback. Use a guest-only TLS certificate for that hostname and its CA in a directory containing `server.pem`, `server.key`, and `ca.pem`. Keep TLS and release signature verification enabled. The runner rejects a host resolution outside loopback and stages only the provided files.

```sh
SIGO_TEST_HC=/fixture/hc node --conditions=@sigo/source tooling/tests/run-secure-cutover.mjs \
  /fixture/previous /fixture/candidate \
  /fixture/previous.json /fixture/candidate.json \
  "$SIGO_RUNTIME_PUBLIC_KEY" /fixture/tls
```

The legacy case confirms signed download through v1 and inspects the selected runtime. If the old supervisor declines promotion because of the Replica schema mismatch, it verifies the staged bytes and exercises local convergence with `update --bootstrap`. The v2 CLI checks the old supervisor's incompatibility before the service restart. After restart the test checks the same Computer ID, link generation, pin, Trusted devices, approval policy, original PTY process and acknowledged input through the CLI and the shared channel client. Preserve the test log and manifest digests separately from ephemeral fixture credentials.

The runner's optional `v2` mode uses two test-key builds of the current tree at 1.0.0 and 1.1.0. It verifies the v2 signed update and injects a Relay standby commit failure after candidate preparation. It checks the previous runtime selection and continued terminal access with the failure in place.

An isolated test-key build of both source revisions can exercise the same two cases. Its evidence is separate from the release-key rehearsal. Record the exact artifacts, both outcomes, and the remote-only inventory before proceeding with SIGO-759.
