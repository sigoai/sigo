---
status: accepted
---

# Desktop-Hosted Companion Shares One Implementation with the CLI

> [ADR-0137](./0137-sigo-sets-up-the-default-core.md) (2027-01-02) replaces the local scan in the order of core selection with the default core, which Sigo installs and starts by itself.

> [ADR-0062](./0062-os-managed-host-daemon.md) supersedes the process model, including Desktop hosting and quit behavior. The OS owns the Host daemon lifecycle, and [ADR-0063](./0063-sigo-cli.md) defines the new CLI entry point and sign-in flow. [ADR-0014](./0014-one-environment-service-per-computer.md) superseded the direct core connection and established one Environment service. The core selection and state directory exclusivity decisions still apply.

The design calls for the desktop app to bundle Companion and run it in the background, while headless servers sign in via `sigo login`. HERD-41 already hosted Companion inside an Electron utility process so it stays online after windows close and stops cleanly on quit. This ADR defines the remaining operational boundaries: which process runs Companion on a computer, who owns process lifecycles, how background availability survives reboot, and how desktop and CLI share one implementation.

## Decision

- **Process model**: Companion stays in an Electron utility process—neither inside the main process nor as a `child_process`. Access uses synchronous `node:sqlite` and relay connections perform continuous I/O that would stall the main UI thread; process isolation also lets `CompanionHost` restart Companion with backoff on unexpected exit. A utility process reuses Electron's Node runtime and `parentPort` without bundling a second runtime.
- **Shared seam at `startCompanion`**: `@sigo/companion/daemon` is the sole implementation. The CLI entry (`apps/companion/src/main.ts`) and desktop entry (`apps/desktop/src/companion-process.ts`) are thin adapters rather than separate packages. `@sigo/companion` publishes `bin: sigo`, and `sigo start` starts the daemon (replacing bare invocation).
- **Single instance**: `startCompanion` holds an exclusive lock on the state directory and returns `already_running` if unavailable rather than starting a second instance. Desktop originally stopped restarting and displayed a CLI-running notice (revised in ADR-0014 / SIGO-164 so Desktop attaches as a client to the CLI Companion, displays "Companion is running via CLI", and takes over hosting if that process stops); the CLI prints the holder and exits non-zero; `sigo status` reports the lock holder. Because locking lives inside `startCompanion`, both adapters automatically obey it.
- **Core selection**: a single resolver chooses the core socket in priority order: explicit `HC_SOCKET` → persisted choice in the state directory → local scan. The workbench, desktop-hosted Companion, and CLI all call it. Both **Change** (onboarding) and **Choose another socket** (core unreachable) write to this persisted choice, and the CLI no longer requires `HC_SOCKET`.
- **Lifecycle ownership**:
  - Core owns terminals and its own process. Neither Desktop nor Companion starts or stops core; they only guide the user when core is missing.
  - Access owns device trust locally in the environment state directory, shared by Desktop and CLI.
  - Companion's process lifecycle belongs to its host: `CompanionHost` in Desktop, or a systemd user unit / launchd LaunchAgent on servers. Companion itself is host-agnostic.
- **Background persistence when windows close**: closing all windows leaves the app and Companion running. All platforms show a tray / menu bar icon whose first row displays status (`Online`, `Local only`, `Not signed in`, `Companion restarting`); macOS uses a template icon and keeps standard Dock behavior. **Quit Sigo** warns that phones will lose access to this computer. Because there is no tray design board, this is recorded as a deviation.
- **Launch at login**: exposed as a toggle in **General** settings, defaulting to on once signed in and off when signed out, launching hidden (`openAsHidden`). Desktop owns this default; Companion is unaware of it.
- **Workbench direct core connection** _(superseded by ADR-0014)_: the desktop main process originally ran its own `CoreSessions` directly against local core so local viewing worked without signing in or when Companion crashed.
- **Interoperable sign-in**: desktop PKCE + deep-link sign-in and `sigo login` (device code) both call `linkEnvironmentToAccount` and write the same state directory. A computer linked via CLI appears in Desktop as linked to an account with Desktop not yet signed in.

## Interface assumptions on Track A (accounts & relay)

- A1: `linkEnvironmentToAccount` is idempotent and returns `linked`, `quota_reached`, or `environment_taken`.
- A2: relay origin comes from `loadAccountLink().service`; after link changes, the host calls `refreshRelay()` to apply it (later simplified by ADR-0014 so Companion reconnects itself via `/api/account/link`).
- A3: at most one Companion connection per `environmentId` is active at a time, with the newer connection winning (`EnvironmentRelay` closes the older one with code `1012`). The local lock prevents two local Companions from kicking each other offline.
- A4: device-code sign-in (RFC 8628) endpoints and copy belong to Track A.

## Rollout order

1. **Single-instance lock and core selection**: add locking and `already_running` in `startCompanion`, wire `CompanionHost`, and implement persisted core selection and picker UI. Verify in isolation per `verify-desktop`: start CLI then Desktop, then reverse—confirm only one Companion and one relay connection exist; switch sockets and verify both workbench and Companion move to the new core via probe PID.
2. **Background residency**: tray status, quit guard, and launch-at-login toggle/defaults. `desktop-companion.spec.ts` verifies tray status and offline transition on quit; launch-at-login asserts config persistence prior to packaged builds.
3. **Server CLI**: `bin: sigo`, `sigo start`, `sigo status` showing lock holder, plus systemd/launchd templates and docs; re-run `self-host.spec.ts` using the `sigo` binary.
4. **Packaging integration**: verify asar utility-process entry resolution, `appId`, and OS login-item authorization alongside SIGO-33 and `package-desktop`.

## Consequences

- At most one Companion runs per state directory on a computer; to hand hosting back to Desktop, stop the CLI Companion first.
- Persisted core selection becomes durable local state and must be documented in `docs/agents/storage-dictionary.md`.
- Tray UI and launch-at-login lack dedicated design boards and are tracked as deviations.
