---
status: superseded by ADR-0072
---

# Host Daemon Memory and Continuity

> Superseded by [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md): the Host daemon moves to Rust with one resident process and an on-demand Runtime process. The product guarantees below are carried into ADR-0072.

Sigo will keep the Host daemon in TypeScript on Bun and reduce the memory it uses while a linked Computer has no connected Workbench. Measure physical footprint across the daemon and its workers. Also track peak memory and terminal input latency under sustained output from multiple terminals.

The owner agreed to these product guarantees during design:

- A Runtime failure caused by a Bot or Routine leaves active local and remote terminals usable.
- Planned upgrades may restart the whole Host daemon. Clients reconnect automatically to the original PTY in `herdr-core`. Acknowledged input is never sent again.
- A coordinated cutover may replace the old protocol, process layout, and storage format. A one-time migration preserves the Computer's identity, Trusted devices, and user settings.

## First prototype

Use one resident process for terminal access, Access, and Secure channels. Run Bots and Routines in a separate Runtime process on demand. Compare against the build with role-specific worker imports on the same linked Computer. Aim to halve the idle physical footprint of the process tree while preserving terminal input latency and recovery under load. Set the release budget after measuring the prototype.

The resident process wakes Runtime for due schedules, incoming webhooks, user requests, and required Routine condition checks. Runtime can exit after active work finishes. Persist the state needed to resume schedules and deduplicate deliveries across process exits and daemon restarts.

The Workspace replica can close live subscriptions when it has no local consumers and no writes awaiting delivery. The next CLI or Bot read catches up from the saved cursor when online, with membership revalidation. Offline reads retain the existing authorization behavior. Continue delivering pending writes from the durable outbox.

## Restart and validation

When reconnecting, the client may briefly queue input it has yet to send and deliver it once it regains control. If the client sent input and lost its receipt, show the uncertain outcome and leave the retry to the user.

During a planned upgrade, give active Bot and Routine work a bounded drain period. After the deadline, mark unfinished work as interrupted and preserve its recorded progress. Keep schedules and pending work durable. A possibly completed external action requires an explicit retry.

For ordinary upgrades, measure the time from disconnect until the original PTY is usable again in controlled local and Relay tests. Target a p95 of at most two seconds. Keep the last rendered frame during reconnect and recover from a fresh snapshot if the cursor expires. Measure the initial migration separately and show progress when it takes longer than two seconds.

Validate the packaged Host daemon on macOS and Linux first. Evaluate the Cloud Environment lifecycle separately, including its hibernation and wake behavior.

This proposal revisits the worker topology and planned-upgrade guarantees in [ADR-0062](./0062-os-managed-host-daemon.md). The transport follows [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md).
