---
status: accepted
---

# Rust Crate DAG v2, Typed Boundaries, and an Async Store

Date: 2026-12-25. Decided in `SIGO-1232` under the spec `SIGO-1231`, on delegation from the owner ("no historical burden, no technical debt, large changes are fine, follow Rust community and nsh best practice"). Amends sections 1, 3 and 4 of [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md), section 3 of [ADR-0087](./0087-native-desktop-workbench-on-nsh.md), and sections 4 and 5 of [ADR-0097](./0097-rust-harness-v2.md). Each decision names the principle of [ADR-0091](./0091-engineering-principles.md) that decides it.

ADR-0082 and ADR-0087 promised thin composition roots. No check enforced that, and the code drifted. Measured on `main` at `13c3c82b1` (production lines: no tests, blank lines or comments; text search, so approximate):

- `sigo-native` has about 53,700 lines, of which 11,500 are AppKit code. The rest is mostly controllers that need neither nsh nor AppKit but can only be tested in a crate that links both.
- `sigo-daemon` has about 16,500 lines against a target of 8,000 to 10,000. About 11,300 of them are whole subsystems.
- `sigo-host-core` has 14 direct dependents and 18 in total. Through it six Desktop crates, `sigo-native` included, link SQLite.
- 193 `spawn_blocking` sites wrap a synchronous store, 53 unbounded channels are created, and 16 type aliases name a boxed future.

This ADR sets the rules. `SIGO-1233` and `SIGO-1234` build the gates, and later tickets move the code. Until a ticket lands, the code follows the old layout. The ownership and dependency tables below were checked against `main` at `ce0b684cc` after SIGO-1154 and SIGO-1230.

## Decision

### 1. Six layers

**Contexts and the crates that combine them get separate layers (P2, P3).** ADR-0082 put both in Layer 3, so each combination needed an allowlisted same-layer edge. Layer 3 now holds one context per crate, Layer 4 holds crates that combine contexts, and process shells move to Layer 5. `sigo-shell-client` and `sigo-bots` move to Layer 4, which removes their eight allowlisted edges.

| Layer                         | Existing crates                                                                                                                                                                                                                                                                                                                                                                                                              | New crates                                                                                                                                                                                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 Foundation                  | `sigo-types`, `sigo-platform`, `sigo-terminal-input`                                                                                                                                                                                                                                                                                                                                                                         |                                                                                                                                                                                                                                                                                        |
| 1 Transport, storage, engines | `herdr-client`, `sigo-channel`, `sigo-explainer-capture`, `sigo-records`, `sigo-release`, `sigo-rpc`, `sigo-service-client`, `sigo-store`, `sigo-terminal-renderer`, `sigo-vt`, `sigo-vt-sys`                                                                                                                                                                                                                                | `sigo-git`, `sigo-host-state`, `sigo-logging`                                                                                                                                                                                                                                          |
| 2 Contracts, host, machines   | `sigo-protocol`, `sigo-relay-initiator`, `sigo-environment-machine`, `sigo-terminal-machine`, `sigo-layout-machine`                                                                                                                                                                                                                                                                                                          | `sigo-daemon-client`, `sigo-environment-store`, `sigo-os-service`                                                                                                                                                                                                                      |
| 3 One context per crate       | Host daemon: `sigo-access`, `sigo-workspace-replica`, `sigo-terminal-streams`, `sigo-workbench`, `sigo-files`, `sigo-conversations`, `sigo-inbox`, `sigo-notifications`, `sigo-peer-environment`. Runtime: `sigo-model-access`, `sigo-connectors`, `sigo-routines`, `sigo-skills`, `sigo-tasks`. Desktop: `sigo-account-client`, `sigo-environment-client`, `sigo-terminal-client`, `sigo-layout-client`, `sigo-chat-client` | `sigo-updater`                                                                                                                                                                                                                                                                         |
| 4 Several contexts            | Host daemon: `sigo-runtime-supervisor`. Runtime: `sigo-bots`. Desktop: `sigo-shell-client`                                                                                                                                                                                                                                                                                                                                   | Host daemon: `sigo-explainers`, `sigo-live-preview`, `sigo-relay-host`, `sigo-runtime-supervisor`, `sigo-environment`. Desktop: `sigo-command-client`, `sigo-scratch-client`, `sigo-web-surface-client`, `sigo-live-preview-client`, `sigo-desktop-supervisor`, `sigo-desktop-updater` |
| 5 Process and binding roots   | `sigo-daemon`, `sigo-runtime`, `sigo-cli`, `sigo`, `sigo-native`, `sigo-web-bindings`                                                                                                                                                                                                                                                                                                                                        |                                                                                                                                                                                                                                                                                        |

A crate depends on lower layers only. These are all the allowed same-layer edges:

| Layer | Edges                                                                                                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | `sigo-platform -> sigo-types`                                                                                                                                       |
| 1     | `sigo-rpc -> sigo-channel`; `sigo-vt -> sigo-vt-sys`; `sigo-explainer-capture -> sigo-git`                                                                          |
| 2     | `sigo-daemon-client -> sigo-protocol`; `sigo-relay-initiator -> sigo-protocol`                                                                                      |
| 3     | `sigo-workbench -> sigo-terminal-streams`; `sigo-notifications -> sigo-inbox`; `sigo-{terminal,layout,chat}-client -> sigo-environment-client`                      |
| 4     | `sigo-relay-host -> sigo-live-preview`; `sigo-runtime-supervisor -> {sigo-live-preview, sigo-relay-host}`; `sigo-environment -> {sigo-explainers, sigo-relay-host}` |
| 5     | `sigo -> {sigo-cli, sigo-daemon, sigo-runtime}`                                                                                                                     |

Layer order does not cover these rules:

- **Branches stay apart (P2).** Host daemon, Runtime and CLI crates never depend on Desktop or Web crates, and the reverse. Both may use `sigo-logging`, `sigo-host-state`, `sigo-daemon-client` and `sigo-os-service`. `sigo-daemon` depends on no Runtime crate. The process shells do not depend on each other, except through `sigo`. `sigo-native` still does not name `sigo-protocol`.
- **Desktop crates do not link SQLite (P3).** The one exception is `sigo-desktop-supervisor`, and `sigo-native` through it. The supervisor reads `instance.lock` through `sigo-store`, because it must identify a Host daemon it cannot negotiate with. Changing that file's format to avoid the link would change persisted data (P4 over P3).
- **`environment.sqlite` is opened by the Host daemon and the CLI only (P2, P4).** The Runtime and Desktop ask the Host daemon. SIGO-1244 introduces the private Host RPC in `sigo-runtime-supervisor` ahead of the rest of the supervisor extraction. The inherited socket carries only the linked identity, a saved core socket and authorizations for the seven typed Relay operations. The Host signs through `sigo-service-client` and checks the live link for each request. Today `sigo-bots`, `sigo-routines` and `sigo-native` (the linked-account notice and local origin lookup) open it directly; `SIGO-1244` ends that.
- **The Web closure stays small (ADR-0098).** `sigo-web-bindings` depends only on `sigo-types`, `sigo-terminal-input`, `sigo-terminal-machine`, `sigo-layout-machine` and `sigo-terminal-renderer`. Those crates gain no dependency that does not build for `wasm32-unknown-unknown`. The new edges from `sigo-layout-machine` and `sigo-terminal-machine` to `sigo-types` carry the ID newtypes; both crates also ban `SystemClock` as `sigo-environment-machine` does.
- **The facade rule covers Layers 3 and 4 (P3).** No crate there exports a `store` or `rpc` module.

### 2. `sigo-host-core` splits by reason to change (P3, P2)

`SIGO-1243` removes the crate. The edges below are the allowed ones.

| Crate                    | Owns                                                                                                                                     | May depend on                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `sigo-host-state`        | State directory and app data paths, socket inspection, startup health, `RuntimeVersion`, and the degradation registry with its own types | `sigo-types`, `sigo-platform`                                                                                           |
| `sigo-logging`           | Log setup, rotation, redaction, reading the log tail and forwarding Desktop logs                                                         | `sigo-types`, `sigo-platform`                                                                                           |
| `sigo-environment-store` | `environment.sqlite` and its schema, link snapshot, link end, and what an Environment is on its computer (ADR-0100)                      | `sigo-types`, `sigo-platform`, `sigo-host-state`, `sigo-store`, `sigo-service-client`                                   |
| `sigo-daemon-client`     | `LocalDaemonClient` over the Unix socket                                                                                                 | `sigo-types`, `sigo-host-state`, `sigo-service-client`, `sigo-channel`, `sigo-rpc`, `sigo-protocol`                     |
| `sigo-os-service`        | launchd and systemd registration, runtime signature checks and command shim installation                                                 | `sigo-types`, `sigo-platform`, `sigo-host-state`, `sigo-logging`, `sigo-service-client`                                 |
| `sigo-updater`           | Runtime store, staging, migration rehearsal, activation, rollback                                                                        | `sigo-types`, `sigo-platform`, `sigo-host-state`, `sigo-store`, `sigo-release`, `sigo-daemon-client`, `sigo-os-service` |
| `sigo-git`               | The hardened read-only Git runner and the Files root rule                                                                                | None                                                                                                                    |

- **`sigo-coding-plans` (added by SIGO-1424, P2 and P3)** is a Layer 1 crate: which coding plans a computer has, and what a Bot without a chosen model answers with. Its only Sigo edge is `sigo-types`. `sigo-model-access` uses it in the Runtime, and `sigo-runtime-supervisor` uses it to describe the first Bot while no Runtime runs ([ADR-0118](./0118-a-bot-from-the-first-use-and-trust-in-steps.md)). One rule then gives one answer in both processes.
- **Who may use them.** `sigo-updater`: `sigo-cli` and `sigo`. `sigo-os-service`: `sigo-cli`, `sigo-desktop-supervisor` and `sigo-updater`, whose rollback restarts the service.
- **`sigo-git` is a crate because it has more than three users (P3).** Files, Workbench, Explainers and the CLI need it, and the Runtime uses it for worktrees and conditions. The security hardening on `main` consolidated the runner in `git_support`.
- **Explainer source resolution moves to `sigo-explainer-capture`**, which already captures the rest of a publication. The CLI can then use it without the Explainers domain. The diff parser moves with it and returns its own types.
- **Migration drift (P4, P2).** The Environment store exposes a typed migration drift query on its error. Relay and runtime supervision use it to stop on drift without matching the underlying SQLite error. The Runtime ledger remains with `sigo-runtime`. The daemon still verifies all ledgers before serving.
- **Small shared pieces move down.** The private atomic file write goes to `sigo-platform`, the updater output lines, lowercase hex and the redacted terminal payload to `sigo-types`, and the attach notice sentinel to `sigo-records`.

### 3. `sigo-daemon` keeps assembly, listening and drain (P3)

| New crate                 | Takes from `sigo-daemon`                                                                | Ticket      |
| ------------------------- | --------------------------------------------------------------------------------------- | ----------- |
| `sigo-explainers`         | `explainer_follow_ups`, `explainer_outbox`, `explainer_native`, `source_comparison_rpc` | `SIGO-1247` |
| `sigo-live-preview`       | `live_preview`                                                                          | `SIGO-1249` |
| `sigo-relay-host`         | `relay_link`, `relay_responder`, `cloud_host`                                           | `SIGO-1249` |
| `sigo-environment`        | `core_manage`, `core_probe`, `account_link`, `computer`, `environment_service`          | `SIGO-1251` |
| `sigo-runtime-supervisor` | `runtime_supervisor`, `runtime_bot_push`, `snapshot_key_rotation`                       | `SIGO-1251` |

Allowed edges below Layer 4, besides `sigo-types`, `sigo-protocol` and `sigo-rpc`, which all five use:

- `sigo-explainers`: `sigo-access`, `sigo-conversations`, `sigo-files`, `sigo-inbox`, `sigo-terminal-streams`, `sigo-environment-store`, `sigo-explainer-capture`, `sigo-git`, `sigo-service-client`, `sigo-store`, `sigo-platform`, `herdr-client`.
- `sigo-live-preview`: `sigo-access`.
- `sigo-relay-host`: `sigo-access`, `sigo-environment-store`, `sigo-host-state`, `sigo-channel`, `sigo-service-client`, `sigo-platform`.
- `sigo-environment`: `sigo-access`, `sigo-inbox`, `sigo-terminal-streams`, `sigo-workbench`, `sigo-environment-store`, `sigo-host-state`, `sigo-logging`, `sigo-service-client`, `herdr-client`.
- `sigo-runtime-supervisor`: `sigo-access`, `sigo-notifications`, `sigo-service-client`, `sigo-environment-store`, `sigo-host-state`, `sigo-channel`, `sigo-platform`, `sigo-coding-plans`.

`sigo-environment` is the host side of the `environment` context in [domain-model.md](../domain-model.md), as `sigo-conversations` serves `sigo-chat-client` (ADR-0102). Live Preview and the runtime supervisor call each other today. The lower crate defines a Port for what it needs, and `sigo-runtime-supervisor` implements it. The device fingerprint function moves to `sigo-access`, which owns device trust, so Explainers does not need the Relay host.

What stays is `daemon`, `drain`, `handoff`, `foreground`, `rpc_router`, `rpc_server` and the wiring. `workbench` moves to `sigo-workbench` in `SIGO-1253`. **The budget is 6,000 production lines.** Today's code without the five subsystems is about 5,300.

### 4. `sigo-native` keeps registration, `bindings/` and `appkit/` (P3, P2)

- **Registration** is `lib.rs`, plus an `app/` module for what must run once per process: the Tokio runtime, the panic hook, launch modes and the keychain choice.
- **`bindings/`** has one file per nsh module, with argument conversion and `JsObject` or `PropEnum` types only. The test-only automation endpoint is a binding too.
- **`appkit/`** holds platform code. It implements Ports and calls no controller.
- **The budget is 12,000 production lines outside `appkit/`**, automation included. The parts that stay measure about 10,300 today, before the new Port implementations.

Controllers move to crates that do not depend on nsh. Each owns its state in one task: a bounded `mpsc` takes commands, a `watch` publishes snapshots, and decisions live in a state machine without IO. A module that is already only a thin binding moves without becoming an actor.

| New crate                  | Owns                                                                                                            | May depend on                                                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `sigo-desktop-updater`     | App update feed, verification, schedule, install handoff                                                        | `sigo-types`, `sigo-platform`, `sigo-release`, `sigo-service-client`, `sigo-environment-client`                                    |
| `sigo-desktop-supervisor`  | The Host daemon that Desktop starts, its verified runtime, the login item, and the installed service (ADR-0101) | `sigo-types`, `sigo-platform`, `sigo-store`, `sigo-host-state`, `sigo-os-service`, `sigo-daemon-client`, `sigo-environment-client` |
| `sigo-scratch-client`      | The Scratch terminal                                                                                            | `sigo-types`, `sigo-platform`, `sigo-environment-client`, `sigo-terminal-client`, `sigo-layout-client`                             |
| `sigo-command-client`      | Shortcuts, Command palette state and Palette memory                                                             | `sigo-types`, `sigo-platform`, `sigo-terminal-client`, `sigo-layout-client`                                                        |
| `sigo-web-surface-client`  | The Web surface host, tabs, appearance, page zoom, and the bridge to the page                                   | `sigo-types`, `sigo-platform`, `sigo-account-client`, `sigo-environment-client`, `sigo-layout-machine`                             |
| `sigo-live-preview-client` | Live Preview windows and the addresses they may load                                                            | `sigo-types`, `sigo-service-client`, `sigo-environment-client`                                                                     |

`sigo-shell-client` gains edges to `sigo-terminal-client`, `sigo-layout-machine`, `sigo-host-state` and `sigo-platform`. The Desktop entry point initializes `sigo-logging`. The Environment client keeps connection generations and backoff, and the terminal and Chat clients keep their recovery paths (SIGO-1154). **Desktop crates in Layer 4 do not depend on each other.** `sigo-native` connects one crate's snapshots to another's commands. Live Preview stays apart from Web surfaces because its pages are untrusted (P4 over P3).

A controller that moves before one it uses reaches it through a temporary Port that `sigo-native` implements. The ticket that moves the second controller deletes the Port.

#### Where each module goes

This lists every `.rs` file under `sigo-native/src`, without the extension. `SIGO-1250` creates `bindings/` first, so `JsObject` types leave each module there before its ticket moves the rest.

| Module                                                                                                                           | Destination                                                                                                                                | Ticket      |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| `lib`                                                                                                                            | Stays: registration and root assembly; bindings split into `bindings/`                                                                     | `SIGO-1250` |
| `core_log`                                                                                                                       | Stays in `bindings/`: a view type and its conversion                                                                                       | `SIGO-1250` |
| `runtime`, `launch`, `agent_mode`, `agent_output`                                                                                | Stays in `app/`: runs once per process, or writes to the process streams                                                                   | `SIGO-1250` |
| `updater`, `updater_schedule`                                                                                                    | `sigo-desktop-updater`; replacing the bundle stays behind the `AppInstaller` Port, because `nsh-updater` may only be used by `sigo-native` | `SIGO-1254` |
| `daemon_supervisor`, `bundled_runtime`                                                                                           | `sigo-desktop-supervisor`                                                                                                                  | `SIGO-1254` |
| `host_service`, `host_service_port`, `host_service_tests`, `host_service_port_tests`                                             | `sigo-desktop-supervisor`: service convergence and the bundled updater subprocess                                                          | `SIGO-1254` |
| `login_item`, `login_item/legacy`, `login_item/port`, `login_item/tests`                                                         | `sigo-desktop-supervisor`; the macOS side of the Port stays in `appkit/`                                                                   | `SIGO-1254` |
| `power`                                                                                                                          | `sigo-environment-client`: sleep and wake drive connections; the OS source stays in `appkit/`                                              | `SIGO-1254` |
| `scratch`                                                                                                                        | `sigo-scratch-client`                                                                                                                      | `SIGO-1255` |
| `shortcuts`, `terminal_keys`                                                                                                     | `sigo-command-client`                                                                                                                      | `SIGO-1255` |
| `web_surface`, `web_host`, `page_zoom`, `carrier_bridge`                                                                         | `sigo-web-surface-client`                                                                                                                  | `SIGO-1255` |
| `sidebar_chrome`                                                                                                                 | `sigo-shell-client`                                                                                                                        | `SIGO-1255` |
| `window`                                                                                                                         | `sigo-environment-client`: open windows decide which connections run                                                                       | `SIGO-1255` |
| `terminal_interactions`                                                                                                          | `sigo-terminal-client`; pasteboard and secure input behind a Port in `appkit/`                                                             | `SIGO-1255` |
| `files_root`                                                                                                                     | `sigo-layout-client`: Scratch and Files share the rule                                                                                     | `SIGO-1255` |
| `workbench`                                                                                                                      | `sigo-shell-client`; the connected core handle goes to `sigo-environment-client`                                                           | `SIGO-1256` |
| `computers`                                                                                                                      | Sessions to `sigo-environment-client`, projection to `sigo-shell-client`                                                                   | `SIGO-1256` |
| `computers/sign_out_trust`, `computer_watch`                                                                                     | `sigo-shell-client`: combine two contexts                                                                                                  | `SIGO-1256` |
| `computers/place`                                                                                                                | `sigo-shell-client`: what an Environment is on its computer (ADR-0100)                                                                     | `SIGO-1256` |
| `layout`                                                                                                                         | `sigo-layout-client`, pending edits to `sigo-layout-machine`, cross-context intents to `sigo-shell-client`                                 | `SIGO-1256` |
| `layout/file_actions`, `layout/pane_resize`, `layout/shell_completion`, `layout/worktree_picker`                                 | `sigo-layout-client`                                                                                                                       | `SIGO-1256` |
| `layout/closing`, `layout/pending_input`, `layout/row_actions`, `layout/targets`                                                 | `sigo-shell-client`: use layout with terminals, Computers or the sidebar                                                                   | `SIGO-1256` |
| `fake_host`                                                                                                                      | Test support of `sigo-environment-client`                                                                                                  | `SIGO-1256` |
| `account`, `confirm_dialog`, `self_host`                                                                                         | `sigo-account-client`                                                                                                                      | `SIGO-1290` |
| `keychain`                                                                                                                       | Stays in `app/`: picks the keychain adapter for the account Port                                                                           | `SIGO-1290` |
| `add_phone`, `owner_devices`, `models`                                                                                           | `sigo-environment-client`: each calls this Computer's Host daemon                                                                          | `SIGO-1290` |
| `presence`                                                                                                                       | `sigo-terminal-client`; the OS signals stay in `appkit/`                                                                                   | `SIGO-1290` |
| `handoff`, `menu_bar`, `deep_link`, `operation_approvals`, `operation_approvals/tests`                                           | `sigo-shell-client`                                                                                                                        | `SIGO-1290` |
| `chat`                                                                                                                           | `sigo-chat-client`                                                                                                                         | `SIGO-1291` |
| `files`, `files/snapshot_store`, `files/terminal_insert`, `files/tests`                                                          | `sigo-shell-client`                                                                                                                        | `SIGO-1291` |
| `local_files`                                                                                                                    | `sigo-shell-client`; opening a file stays in `appkit/` behind a Port                                                                       | `SIGO-1291` |
| `inbox`, `explainer_ready`                                                                                                       | `sigo-shell-client`                                                                                                                        | `SIGO-1291` |
| `projection`, `state`                                                                                                            | `sigo-shell-client`; `signal.set` stays in `bindings/`                                                                                     | `SIGO-1291` |
| `live_preview`, `live_preview/controller`, `live_preview/controller_tests`, `live_preview/machine`, `live_preview/machine_tests` | `sigo-live-preview-client`                                                                                                                 | `SIGO-1291` |
| `live_preview/port`                                                                                                              | The trait to `sigo-live-preview-client`; its macOS implementation stays in `appkit/`                                                       | `SIGO-1291` |
| `automation`, `automation_terminal`, `menu_probe`                                                                                | Stays in `bindings/automation/`: test-only endpoint, not in release builds                                                                 | `SIGO-1257` |
| `native_metrics`                                                                                                                 | Stays in `app/`: each controller exposes its counters, and this module reads them                                                          | `SIGO-1257` |
| `numeric`                                                                                                                        | Stays in `appkit/`: pixel math; a moved crate keeps its own helper (ADR-0097)                                                              | `SIGO-1257` |

All `appkit/` modules stay: they call AppKit, WebKit, CoreText or Metal, or support the views that do. `SIGO-1257` removes their calls to controllers.

- `appkit/{mod, alert, divider, glyph_cache, headless, idle, live_preview, live_preview_host, live_preview_isolation, login_item, open_panel, pane_edit, power, presence, resize_keys, screenshot, ui_automation, view_probe, webkit, window_focus, window_placement}`
- `appkit/pane/{mod, accessibility, automation, clipboard, drag_drop, ime, input, keys, layer, pointer, render_thread, resize_tx, secure_input, submitter, viewport, vsync}`
- `appkit/webview/{mod, bridge_script, content_rules, data_store, delegate, dialog, policy, scheme_handler, window_drag}`

### 5. `sigo-protocol` stays one crate (P3)

Every user of a message type also gets `sigo-rpc` and `sigo-channel`. Splitting messages from generated services would avoid that, but few crates would gain: of 24 direct users, 23 also reach `sigo-channel` another way. Only `sigo-account-client` does not. The split would add a crate, a second code generation step and new paths for every package. Section 6 already limits where message types appear.

The crate does not build for `wasm32-unknown-unknown`, because `sigo-channel` brings in Tokio's network code. That blocks nothing now: ADR-0098 keeps the Web connection in TypeScript. Reconsider the split when a wasm crate, or two more crates without transport, need the messages.

### 6. Boundary rules

- **IDs are parsed once (P2).** Protobuf, SQL rows, CLI arguments, tool arguments and JS are the boundaries. Inside them, signatures and fields use the `sigo-types` newtypes, never a string named `*_id`. The newtypes hold `Arc<str>`, so a clone does not copy the text.
- **Wire types stay in adapters (P2, P4).** `sigo_protocol` types appear only in RPC adapters and one conversion module per crate. `Trailer` appears only in RPC adapters. Domain errors are enums that keep the error below them as `#[source]`. Wire bytes, error codes and persisted formats do not change.
- **Blocking work belongs to `sigo-store` (P3, P5).** `spawn_blocking` appears nowhere else. Other blocking work uses an async API or a thread that its owner joins, with the reason written there.
- **The store is async (P1, P3).** `SqliteStore` runs writes on its writer thread in call order and returns results through a oneshot. Reads run on threads the store owns. Dropping the caller's future neither blocks nor corrupts a write. The synchronous interface remains only for CLI paths that start no Tokio runtime and for migration rehearsal.
- **An unbounded channel states its reason (P1, P5).** Write `// Unbounded: <reason>` immediately above each creation statement or call. Explain what limits the backlog. Otherwise a channel is bounded and says what happens when it is full.
- **Ports have two uses (P3).** A Port is a trait that crosses a crate boundary as `Arc<dyn ...>`. It exists when the direct call needs an edge that section 1 forbids, or when production code has two implementations. A test double does not count. Otherwise use the concrete type, and pass a single value directly or as a `watch`. One exception: `sigo-bots` has `AttemptTerminalsPort` with one implementation, in `sigo-runtime` (ADR-0104). The Runtime reaches the terminals through the socket of its Host daemon, and how a process finds that socket, connects and stops belongs to the process shell, not to the context.
- **Shutdown uses one `CancellationToken` tree (P2).** No second shutdown signal runs beside it, and nothing sleeps to wait for a flush. `RuntimeSupervisor` and `RelaySupervisor` stay single-owner actors in their new crates. The rest of ADR-0082 section 4 stands.

### 7. Async traits use one `BoxFuture` alias (P5, P3)

`sigo-types` exports the only alias:

```rust
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;
```

Native `async fn` does not work here. Probes compiled with the pinned toolchain, `rustc 1.99.1 (58cf8f9c3 2026-10-13)`, edition 2024:

| Probe                                                       | Result                                                                |
| ----------------------------------------------------------- | --------------------------------------------------------------------- |
| `async fn` in a trait, used as `Arc<dyn Port>`              | `E0038`: the trait is not dyn compatible                              |
| `-> impl Future + Send` in a trait, used as `Arc<dyn Port>` | `E0038`: the trait is not dyn compatible                              |
| `async fn` in a generic trait, awaited in a `Send` task     | Error: the future is not `Send`                                       |
| The alias, used as `Arc<dyn Port>` in a `Send` task         | Compiles without warnings and runs                                    |
| `async_fn_in_dyn_trait` feature                             | `E0554`: not allowed on stable, and marked incomplete by the compiler |

The generated RPC service traits keep `-> impl Future + Send`. They are generated, use static dispatch and never become `dyn`. Reconsider the alias when the pinned stable toolchain accepts the first probe.

### 8. Gates start with a baseline that can only shrink (P5)

These rules join `cargo xtask invariants` (ADR-0097 section 4):

| Rule                                                                         | Built by                                              |
| ---------------------------------------------------------------------------- | ----------------------------------------------------- |
| At most 1,000 production lines per file, generated code excluded             | `SIGO-1233`                                           |
| `clippy::too_many_lines`, with its threshold in `clippy.toml`                | `SIGO-1233`                                           |
| Line budgets of `sigo-daemon` and `sigo-native`                              | `SIGO-1233`                                           |
| Unbounded channel reasons, ID types, `spawn_blocking`, wire types, `Trailer` | `SIGO-1234`                                           |
| The layers and edges of section 1                                            | `SIGO-1243` first, then each ticket that adds a crate |
| Each SQLite database is opened only by its owner                             | `SIGO-1244`                                           |

- **Existing violations go into a committed baseline file.** An entry may shrink or be deleted. A new or larger entry fails, and so does an entry larger than the code it covers. Every entry names the ticket that clears it.
- **Boundary checks use `tooling/xtask/boundaries.toml`.** Each rule and crate has a cleanup ticket and exact counts by source file. The production syntax checks recognize `rpc`, `rpc_*` and `*_rpc` as RPC adapters. ID parsing also allows `rows`, `sql_rows`, `row_mapping` and the CLI's `cli` and `args` modules. Host daemon and Runtime code may use `sigo_protocol` in RPC adapters and dedicated `proto`, `proto_edge`, `conversion`, `conversions` or `wire` modules. The client public API and `sigo-native` rules in ADR-0087 still apply. Only RPC adapters may use `Trailer` outside the crates that define and publish the wire contract.
- **For `too_many_lines`, an entry pairs with a local `expect`.** An `expect` without an entry fails, and the xtask counts the lines, so the function cannot grow.
- **The last ticket of each topic empties its baseline** and makes the rule strict. `SIGO-1259` deletes the mechanism.
- **A failure names the place, the value, the limit and the fix (P1).**
- **The crate graph has no baseline.** It already passes, and each ticket changes the graph and the rule together.

`too_many_lines` therefore leaves the allowed list of ADR-0097 section 5, and six lints remain. ADR-0097 called it noise for applications, but production code has functions of 842, 1,065 and 1,735 lines, so a gate (P5) is worth the cost of splitting them.

## Trade-offs between principles

- **More crates or more concepts (P2 over P3).** Eighteen new crates are many. Each has one owner of state or one reason to change, and Desktop logic becomes testable without a window. Where neither held, no crate was added: Explainer sources, sleep events and the login item joined existing owners.
- **Typed errors or stable text (P4 over P2).** Domain errors change shape, but codes and messages on the wire stay as they are.
- **Moving code or a faster app (P4 and P1 over P3).** Persisted file names, formats and locations stay. Terminal latency, memory and startup budgets are measured again in each phase.

## Considered options

- **Keep five layers and allowlist more edges.** Rejected: the new crates would need 28 same-layer entries in Layer 3, and the list would stop meaning anything.
- **One `sigo-desktop` crate for all controllers.** Rejected: it would be the new `sigo-native`, only without AppKit.
- **Move each `sigo-host-core` part into its main user.** Rejected: the CLI, Host daemon and Desktop share most parts, so new cross-context edges would appear.
- **Ports between every pair of contexts, as before.** Rejected: most have one implementation that forwards a call. Layer 4 makes the direct edge legal.
- **The `async-trait` crate.** Rejected: it generates the same boxed future and adds a macro dependency.
- **Strict gates from the first day.** Rejected: every later ticket would have to land at once.

## Consequences

- `sigo-host-core` disappears, and 18 crates join the workspace, for 63 product crates.
- Desktop controllers can be tested on Linux CI.
- `GLOSSARY.md` needs no new entry. Crate names use its existing terms, and `sigo-desktop-supervisor` and `sigo-updater` avoid calling anything but the Runtime process "runtime".
- [domain-model.md](../domain-model.md) and [storage-dictionary.md](../agents/storage-dictionary.md) describe the current code. The ticket that moves a store updates its owner there, and `SIGO-1259` checks both.
- A later ticket that needs an edge, crate or exception not listed here amends this ADR first.
