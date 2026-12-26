---
status: accepted (amended by ADR-0103)
---

# One OS-Managed Host Daemon That Follows Desktop

> Amended by [ADR-0103](./0103-a-bot-is-a-real-agent-session.md): with step 1 the separate Runtime process goes. A Bot's agent then runs in `herdr-core`, so an upgrade of the daemon no longer interrupts it.

Date: 2026-12-25. Accepted by the owner on 2026-12-25, under the brief "ultimate user experience, no legacy constraints, no technical debt, large changes are fine, follow Rust community and NSH best practice". Amends [ADR-0062](./0062-os-managed-host-daemon.md), [ADR-0068](./0068-host-daemon-recovery-and-runtime-convergence.md) and [ADR-0087](./0087-native-desktop-workbench-on-nsh.md). Implemented by SIGO-1311 and SIGO-1312 on 2026-12-25; the release gate still has to pass with a signed candidate.

Desktop 0.1.30 was installed on a Mac whose LaunchAgent still served Host daemon 0.1.25. Desktop speaks only Environment protocol 2 and that daemon only protocol 1, so the window said "Run sigo update in a terminal on this computer" and offered `Try again`, which could not help. The bundled `sigo update --bootstrap` fixed it with one command.

ADR-0068 already says that Desktop upgrades an older serving daemon once per launch. NSH Desktop does not, because it has two owners for one process:

- ADR-0062 and the [glossary](../../GLOSSARY.md) say that the operating system supervises the Host daemon.
- NSH Desktop also starts the bundled daemon as its own child, supervises it, and stops it on quit. Update, exit and recovery exist once per owner, and `Update` is offered only for the child.

A daemon that is older but still compatible is worse: Desktop connects to it and nobody learns that the new runtime never started.

## Decision

### One owner (P2)

- **The service manager is the only owner of the installed Host daemon.** A release build of Desktop installs, starts and connects to the LaunchAgent. It never runs the daemon as a child process.
- **Quit Sigo closes Desktop only.** The computer stays reachable. `Turn off on this computer` stops the service and it stays off across logins and updates until the person turns it on. `Remove Sigo` uninstalls it. There is no question on quit.
- **Start at login is about the app.** The service starts at login by itself unless it is turned off.
- **The installed state directory belongs to the service.** A daemon that holds it any other way, such as a child left by Desktop 0.1.30 or older, is stopped and replaced by the service during convergence.
- The child mode is deleted in the same release: `DaemonHolder::DesktopManaged`, `DaemonAction::SpawnManagedDaemon`, the managed restart backoff, `adopt_replacement_pid`, `desktop_daemon_pid`, the `desktop` value of `SIGO_DAEMON_HOST`, `can_update_computer`, and the quit confirmation.

### The daemon follows Desktop (P1)

- **Desktop converges the daemon at launch, before the workbench opens.** Who started the daemon and whether the protocols match do not decide whether it is upgraded, only when.

| Serving daemon                           | Result                                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Same version, run by the service         | `Current`                                                                                        |
| Same version, outside the service        | As an older one: `UpgradeNow`, or `UpgradeWhenIdle` while a Bot turn runs                        |
| Older, protocols do not match            | `UpgradeNow`                                                                                     |
| Older, compatible, no Bot turn runs      | `UpgradeNow`                                                                                     |
| Older, compatible, a Bot turn runs       | `UpgradeWhenIdle`: open the workbench, upgrade when the turns end                                |
| Older, compatible, activity not reported | `UpgradeNow`                                                                                     |
| Newer                                    | `DesktopOutdated { compatible }`: never downgrade; when not compatible, ask for a Desktop update |
| None, or it cannot start                 | Install the bundled runtime and start the service                                                |
| Turned off by the person                 | Install the bundled runtime, do not start                                                        |

- **The decision is one pure function** in `sigo-environment-machine`, beside the existing sans-IO machine. Versions are parsed to `SemVer` once at the boundary; a missing version counts as older.
- **One attempt per launch and bundled version.** After a failure the previous runtime is restored. If it is compatible, the workbench opens and Settings says so. If not, the window says so and offers `Try again`.

### One way to upgrade (P3)

- **`sigo update --bootstrap` is the only implementation.** It gains service installation and the replacement of a holder that is not the service. Staging, signature check, migration rehearsal, cutover, health check and rollback stay as they are.
- **It stays a separate process in its own process group**, so quitting Desktop in the middle cannot leave a half-finished cutover without its rollback.
- **Desktop reads typed progress and errors** from `--json` as versioned lines, instead of an exit code.

### Activity is reported by its owner (P2, P4)

- `StatusResponse` gains an optional activity that says whether Bot turns run. The Host daemon decides it; Desktop does not infer it from Bot state. The field is additive, so the protocol integer stays.
- The change to idle is pushed, not polled ([ADR-0093](./0093-event-driven-desktop-and-idle-release-gate.md)).

### Only the installed app does this (P4)

- Convergence needs a signed release build and the default state directory of [ADR-0100](./0100-one-installed-environment-per-computer.md).
- Development, automation and preview builds only attach to a daemon that their tooling started in another state directory. They refuse the default state directory, so trying or testing a build cannot replace the runtime of the daily one.

### NSH

- One Rust store owns the service state and publishes one snapshot. Work runs on `ShellRuntime` and is cancelled with it.
- TSX receives one discriminated union and renders it. It compares no versions and combines no booleans.

## Considered options

- **Offer `Update` for every owner.** Rejected: it asks a person for something Sigo can do (P1) and keeps both owners.
- **Keep the child and upgrade both kinds.** Rejected: every rule about exit, recovery and update would stay double (P3).
- **Keep supporting the previous protocol.** Rejected: it hides an old daemon instead of replacing it, and ADR-0062 has no protocol fallback.
- **Call the updater inside the Desktop process.** Rejected: errors would be typed for free, but quitting Desktop could stop a cutover before its rollback.
- **`SMAppService` with the daemon inside the app bundle.** Rejected again, as in ADR-0062: replacing the app would replace a running executable, there would be no previous runtime to return to, and an installation with only the CLI could not use it.
- **Always upgrade at once.** Rejected: it can end a Bot turn for an upgrade that can wait.

## Consequences

- An updated Desktop never talks to an older daemon for longer than the Bot turns that were running.
- Every restart of the daemon disconnects phones and browsers for a moment. Terminals continue in `herdr-core`.
- A Bot turn that starts between the check and the restart is treated like any other daemon restart.
- macOS may announce the background item once, and a person can disallow it in System Settings. Desktop has to recognize that and lead there.
- Desktop 0.1.30 and older cannot repair themselves. Installing a release with this change repairs them.
- A daemon started by hand with `sigo daemon run` in the default state directory does not survive a Desktop launch. Development uses another directory.

## Delivery

1. Decision function with property tests, the activity field, and the extended `sigo update --bootstrap`.
2. Desktop moves to the service, and the child mode is deleted.

Both ship in one release.

## Evidence required

A release gate installs the new Desktop over **published** 0.1.25 and 0.1.30 runtimes, not stand-ins, with real launchd and an isolated `herdr-core`, and covers:

- a LaunchAgent that is older and incompatible, and one that is older and compatible;
- a child left by an older Desktop, and one started by hand;
- a running Bot turn, which finishes before the upgrade;
- a candidate that does not start: the previous runtime serves again, also when only a child of an older Desktop ran it;
- Desktop quit during the upgrade;
- a computer that was turned off stays off;
- a newer daemon is not downgraded;
- quit leaves the daemon serving with the same process.

In every case the terminal processes keep their PIDs and no output is lost or repeated.

The gate is `tooling/tests/desktop-upgrade-gate.spec.ts`. It starts and quits the signed app from outside and looks at launchd, processes and terminal output, so signed builds carry no test entry. Two scenarios need a daemon that no published version can be, so they run release variants built from the same tree: the Bot turn (published versions do not report their activity) and the newer daemon. The `upgrade-gate` job of the release workflow has to pass before anything is published, and `signed-rehearsal` runs the same job without publishing.
