# Rust rewrite parity matrix

This matrix is the definition of done for the Rust rewrite of the Sigo CLI and the Host daemon ([ADR-0072](./adr/0072-rust-host-daemon-and-sigo-cli.md)). It lists every capability of the TypeScript Host daemon, the TypeScript CLI, and the context server code that only runs inside the daemon, and it is the input for splitting capability slices into tickets. A capability reaches parity when its Rust slice ships and every E2E spec listed for it passes against the Rust executable. Capabilities marked **No coverage** need the black-box cases proposed in [Coverage gaps](#8-coverage-gaps-and-proposed-black-box-cases) before the TypeScript implementation can be deleted.

The inventory was taken at commit `178330c2` of the `feat/sigo-818-rust-rewrite` branch and re-audited against `main` HEAD (`82596c27`) in `SIGO-874` (Stage 11 cutover) before deleting `apps/cli`, `apps/host-daemon`, and `packages/hc-rpc`. See [Cutover Re-audit Against `main` HEAD (`82596c27`)](#9-cutover-re-audit-against-main-head-82596c27) below.

## Legend

**Stages** (from the SIGO-818 delivery plan):

| Stage | Name                                                                                                                         |
| ----- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1     | Spike and this matrix                                                                                                        |
| 2     | Foundations: workspace, Protobuf and `buf`, Secure channel, terminal records, `herdr-client`, store, Service client, vectors |
| 3     | Daemon: Access, Streams, Relay, Files, Conversations, Live preview, Notifications, Cloud hosting, Layout, service, upgrade   |
| 4     | CLI: ADR-0063 P1 and P2 commands, cross-Computer initiator, Agent context and approval                                       |
| 5     | Workspace replica, CLI P3 commands, document editing                                                                         |
| 6     | Runtime: Bots, Routines, Connectors, Model access, Skills                                                                    |
| 7     | Client switch: Web, Desktop, and Mobile use the generated daemon client; Desktop uses the Unix socket; pins use labels       |
| 8     | Cutover: installer removes the old service; delete `apps/cli`, `apps/host-daemon`, and `packages/hc-rpc`                     |

**Crates** (ADR-0072 process model and SIGO-818 module list): `sigo` (the executable and every CLI command), `sigo-daemon` (resident process), `sigo-runtime` (on-demand Runtime process), `sigo-channel` (Secure channel, mux), `sigo-rpc` (RPC framing and wire types), `sigo-records` (terminal records revision 10), `sigo-store` (SQLite), `sigo-protocol` (generated from `proto/`), `sigo-service-client` (Service API), `herdr-client` (herdr-core client).

**Runnability classes** for E2E specs. Each spec in `tooling/tests` is assigned one class in [E2E runnability](#7-e2e-runnability):

| Class        | Meaning                                                                                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLI`        | Talks to the daemon only through the compiled `sigo` executable, herdr-core, the Service, and the file system. Runs against the Rust executable as soon as `SIGO_TEST_CLI` points at it, before the client switch.                                       |
| `CLI*`       | Mostly `CLI`; the listed tests need one of the other classes.                                                                                                                                                                                            |
| `Helper`     | Drives the daemon directly with TypeScript protocol helpers in `tooling/tests` (`environment-client.ts`, `records-channel.ts`, `files-channel.ts`, `conversations-channel.ts`, Local owner `fetch`). Needs those helpers on the generated daemon client. |
| `Browser`    | Needs a Web build that uses the generated daemon client.                                                                                                                                                                                                 |
| `Desktop`    | Needs a Desktop build that uses the generated daemon client over the Unix socket (`@desktop` project).                                                                                                                                                   |
| `Internal`   | Starts the TypeScript daemon in process or imports daemon or context server modules. Must be rewritten against the executable or turned into golden vectors.                                                                                             |
| `Rewrite`    | Tests the TypeScript worker model that ADR-0072 supersedes. Keep the user-visible guarantees and rewrite the mechanics.                                                                                                                                  |
| `Retire`     | Tests a TypeScript-only migration that has no Rust equivalent.                                                                                                                                                                                           |
| `Not daemon` | Exercises only the Service or client code with mocks. Unaffected by the rewrite.                                                                                                                                                                         |

There are no automated device specs in `tooling/tests`. Mobile behavior is verified with the `verify-mobile` skill on a generated-client build in stage 7.

In coverage columns, a spec name means `tooling/tests/<name>.spec.ts`. `(D)` means the spec names the route, operation, or command directly. `(I)` means it reaches the capability through a client UI or a CLI command, judged from the test title and body.

## Method

Lists come from these single sources, not from documentation:

- **Native control plane**: `nativeProtocolContract` in `apps/host-daemon/src/native-protocol-contract.ts`, the discriminated unions it references, and the WebSocket upgrade routes in `apps/host-daemon/src/protocol-socket.ts`.
- **HTTP API**: the route tables `OWNER_ROUTES`, `DEVICE_ROUTES`, `INBOX_ROUTES`, and `BOT_ROUTE_GROUPS` combined in `apps/host-daemon/src/http.ts`, the switch in `apps/host-daemon/src/workbench-api.ts`, and the special cases in `apps/host-daemon/src/daemon-http.ts`. These were dumped by importing the tables with `node --conditions=@sigo/source`.
- **Stream channels**: every `StreamChannelRegistration` (`terminal-records-socket.ts`, `files-channel.ts`, `conversations-channel.ts`), the request unions `filesRequestHeaderSchema` and `conversationsRequestSchema`, terminal record kinds in `contexts/terminals/src/records/format.ts`, and NDJSON streaming routes.
- **CLI**: the Stricli route map in `apps/cli/src/app.ts`, walked with `getAllEntries()`, plus the argument switch in `apps/cli/src/main.ts`.
- **Background jobs**: `apps/host-daemon/src/daemon-lifecycle.ts`, `daemon-subsystem-loaders.ts`, `daemon-relay-link.ts`, every `backgroundFailed(...)` call, and every `setInterval` in daemon sources.
- **Coverage**: a search of `tooling/tests` for each path literal, its exported constant name, each CLI argument sequence, and the device helpers `runDevices` and `runLogin`, then a manual pass over test titles for UI-level coverage.
- **Runnability**: the transitive local import graph of each spec, checked for `host-daemon-fixture.ts` (compiled executable), `startHostDaemon` or other daemon value imports (in process), the Playwright `page` fixture, the `@desktop` tag, and protocol helpers.

## 1. Native control plane

Today: oRPC over WebSocket on the owner-only Unix socket (`/rpc`), plus a raw WebSocket for local attach. Rust: Protobuf services under `proto/sigo/<context>/v1/` on the mux, authorized by peer credentials. Every operation below is also callable through `sigo api <procedure>`.

| Procedure / operation                                  | Context     | Crate                   | Stage | E2E coverage                                                             |
| ------------------------------------------------------ | ----------- | ----------------------- | ----- | ------------------------------------------------------------------------ |
| `hello` (version and `features` negotiation)           | environment | `sigo-daemon`           | 3     | environment-protocol (D), cli-doctor (D), sigo-cli (I)                   |
| `status`                                               | environment | `sigo-daemon`           | 3     | cli-api (D), sigo-cli, single-instance, daemon-service (I)               |
| `diagnostics` (core, Relay, stores, degraded modules)  | environment | `sigo-daemon`           | 3     | cli-api (D), cli-doctor (I)                                              |
| `ownerWorkbench` `catalog`                             | terminals   | `sigo-daemon`           | 4     | cli-api (D), cli-workbench, cli-agent (I)                                |
| `ownerWorkbench` `screen`                              | terminals   | `sigo-daemon`           | 4     | cli-api (D), cli-workbench, cli-terminal-attach (I)                      |
| `ownerDevice` `list`, `policy`                         | access      | `sigo-daemon`           | 4     | cli-api (D), sigo-cli, cli-operation-approval (I)                        |
| `ownerDevice` `approve`, `confirm`, `deny`             | access      | `sigo-daemon`           | 4     | approval, new-device, device-restore, cli-agent (I)                      |
| `ownerDevice` `restore`, `revoke`                      | access      | `sigo-daemon`           | 4     | host-daemon-workers, sigo-cli, secure-inbox (I)                          |
| `remoteComputer` `connect`, `devices`                  | environment | `sigo` + `sigo-channel` | 4     | cli-remote-computer, cli-agent, cli-terminal-write (I)                   |
| `remoteComputer` `workbench`                           | environment | `sigo` + `sigo-channel` | 4     | cli-remote-computer (I)                                                  |
| `remoteComputer` `update`                              | environment | `sigo` + `sigo-channel` | 4     | cli-remote-computer (I)                                                  |
| `remoteComputer` `rename`, `unlink`                    | environment | `sigo-service-client`   | 4     | cli-remote-computer, token-login (I)                                     |
| `agentCommand` `list`, `wait` (owner and remote scope) | terminals   | `sigo-daemon`           | 4     | cli-api (D), cli-agent (I)                                               |
| `agentCommand` `reply`, `stop` (owner and remote)      | terminals   | `sigo-daemon`           | 4     | cli-agent (I)                                                            |
| `terminalWrite` `send` (owner and remote scope)        | terminals   | `sigo-daemon`           | 4     | cli-terminal-write (I)                                                   |
| `terminalWrite` `exec` (owner and remote scope)        | terminals   | `sigo-daemon`           | 4     | cli-terminal-write (I)                                                   |
| `ownerAttach` (`/cli/terminal/attach` WebSocket)       | terminals   | `sigo-daemon` + `sigo`  | 4     | cli-terminal-attach (I)                                                  |
| Owner-only socket, short private fallback directory    | access      | `sigo-daemon`           | 3     | cli-terminal-attach, host-daemon-workers (D, import the TypeScript path) |
| Workspace replica socket (CLI to replica)              | workspaces  | `sigo-daemon` + `sigo`  | 5     | cli-workspace, workspace-replica-ondemand (I)                            |

Workspace replica socket requests: `catalog`, `select`, `task_list`, `task_view`, `document_list`, `document_view`, `project_list`, `project_view`, `mutate` (`tasks.create`, `tasks.update`, `tasks.comment`, `documents.create`, `projects.create`, `projects.update`, `projects.delete`, `projects.restore`), and `forget`. All are reached through the P3 commands in [CLI command tree](#4-cli-command-tree).

## 2. Stream channels

| Channel                                                             | Transport today                                       | Context       | Crate                          | Stage | E2E coverage                                                                                                                              |
| ------------------------------------------------------------------- | ----------------------------------------------------- | ------------- | ------------------------------ | ----- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Terminal records rev 6 (`/api/terminal/records`)                    | Loopback WebSocket, Relay tunnel, Desktop MessagePort | terminals     | `sigo-records` + `sigo-daemon` | 2, 3  | terminal-data-channel, take-in-channel, input-receipt, high-throughput-single-connection (D); most Browser and Desktop terminal specs (I) |
| Terminal records for CLI Relay attach (`/api/cli/terminal/records`) | Secure channel                                        | terminals     | `sigo-daemon` + `sigo`         | 4     | cli-terminal-attach (I)                                                                                                                   |
| Files channel `sigo.files.v1` (`/api/files/channel`)                | Loopback WebSocket, Relay tunnel, Desktop MessagePort | files         | `sigo-daemon`                  | 3     | files-channel, files-offline (D); other files-\* specs (I)                                                                                |
| Conversations channel `sigo.conversations.v1`                       | Loopback WebSocket, Relay tunnel, Desktop MessagePort | conversations | `sigo-daemon`                  | 3     | conversations-relay (D); conversations-\*, desktop-chat (I)                                                                               |
| Environment stream (`/api/environment/stream`, NDJSON)              | HTTP stream, Relay                                    | environment   | `sigo-daemon`                  | 3     | environment-protocol, environment-relay, mobile-environment-recovery, high-throughput-single-connection, machine-target-isolation (D)     |
| Layout watch (`/api/layout/watch`, NDJSON)                          | HTTP stream, Relay                                    | layout        | `sigo-daemon`                  | 3     | workbench-contract, inbox-navigation, relay-experience-budget (D); layout-sync (I)                                                        |
| Inbox stream (`/api/inbox/stream`, early subscribe)                 | HTTP stream, Relay early data                         | terminals     | `sigo-daemon`                  | 3     | agent-inbox, workbench-contract, desktop-handoff, workbench-routes (D)                                                                    |
| Inbox topic (`/api/channel/topics/inbox`, early subscribe)          | Relay early data (ADR-0066)                           | terminals     | `sigo-daemon` + `sigo-channel` | 3     | secure-inbox (I)                                                                                                                          |
| Inbox display topic (`/api/channel/topics/inbox-display`)           | Relay                                                 | terminals     | `sigo-daemon`                  | 3     | **No coverage**                                                                                                                           |
| Bot stream (`/api/bots/stream`)                                     | HTTP stream, Relay                                    | bots          | `sigo-runtime`                 | 6     | bot-live-reply, bots (I)                                                                                                                  |
| Terminal previews (`/api/terminal/previews`)                        | HTTP stream, Relay                                    | terminals     | `sigo-daemon`                  | 3     | relay-experience-budget (D); quick-reply, workspaces (I)                                                                                  |
| Local channel (`/api/channel/local`) and ping                       | Loopback, Relay                                       | relay         | `sigo-channel`                 | 2, 3  | **No direct coverage**; every Relay spec opens a channel (I)                                                                              |
| Desktop in-process channels (`acceptChannel`, `openLocal*`)         | MessagePort inside Electron                           | relay         | replaced by the Unix socket    | 7     | files-channel (D, Internal); every Desktop spec (I)                                                                                       |
| Relay control frames: Live preview request and response             | Relay WebSocket                                       | bots          | `sigo-daemon`                  | 3     | **No coverage** (Remote Live Preview)                                                                                                     |
| Relay control frames: webhook deliver, drain, ack                   | Relay WebSocket                                       | routines      | `sigo-daemon` + `sigo-runtime` | 6     | runtime-ondemand, bot-routines (I)                                                                                                        |

Terminal record kinds that must keep byte-identical behavior (golden vectors in stage 2): client to daemon `mount`, `unmount`, `visibility`, `take`, `resize`, `input`, `image`, `file_upload`, `paste_cancel`, `budget`, `cell`, `colors`, `reply`, `control`; daemon to client `hello`, `mounted`, `resume_started`, `unmounted`, `output`, `size`, `input_receipt`, `paste`, `file_uploaded`, `end`. Coverage: take-in-channel (`take`), input-receipt (`input_receipt`), terminal-data-channel (`hello`, `resume_started`), relay-image-paste, machine-image-paste and terminal-clipboard (`image`, `paste`), terminal-file-upload and terminal-file-drop (`file_upload`), kitty-replies (`reply`), terminal-appearance (`colors`, `cell`), terminal-viewer-split and terminal-writer-split (`visibility`, `resize`), high-throughput-single-connection and relay-experience-budget (`budget`).

Files and Conversations channel operations take the context, crate, and stage of their channel row.

Files channel operations:

| Operation                           | E2E coverage                                          |
| ----------------------------------- | ----------------------------------------------------- |
| `root.open`                         | files-channel (I, Internal)                           |
| `root.open_file`, `root.open_space` | files-pane, files-send-and-actions (I)                |
| `terminal.resolve`                  | files-terminal-links, desktop-terminal-file-links (I) |
| `dir.list`                          | files-remote-machine (I, Internal), files-channel (I) |
| `file.read`                         | files-peek (I), files-offline (D)                     |
| `file.diff`                         | files-diff (I, Internal)                              |
| `search`                            | files-search (I, Internal)                            |
| `watch`                             | files-watch (I, Internal)                             |
| `changes.watch`                     | files-changes (I, Internal)                           |
| `visibility`, `open_files`          | files-remote-machine polling lifecycle (I, Internal)  |
| `cancel`                            | files-peek, files-search (I)                          |

Conversations channel operations:

| Operation      | E2E coverage                                                        |
| -------------- | ------------------------------------------------------------------- |
| `open`         | conversations-bridge, conversations-claude, conversations-relay (D) |
| `close`        | conversations-relay (I)                                             |
| `send`         | conversations-bridge (D), conversations-claude-ui (I)               |
| `image`        | conversations-claude-ui, desktop-chat (I)                           |
| `image_cancel` | **No coverage**                                                     |
| `commands`     | conversations-bridge-controls, conversations-claude-ui (I)          |
| `suggestion`   | conversations-claude-ui (I)                                         |
| `older`        | conversations-claude-ui, conversations-stop (I)                     |
| `stop`         | conversations-stop, conversations-bridge-controls (I)               |
| `set_config`   | conversations-bridge-controls (I)                                   |

## 3. Loopback gateway and HTTP routes

Today every route below is a `POST` JSON route on the loopback listener (Local owner cookie) and, for Trusted devices, over the Secure channel. In Rust each becomes a Protobuf method on the mux. `Owner` means Local owner only, `Device` means Trusted device only, `Both` means either.

### Gateway

| Capability                                                          | Context     | Crate         | Stage | E2E coverage                                                       |
| ------------------------------------------------------------------- | ----------- | ------------- | ----- | ------------------------------------------------------------------ |
| Bind `127.0.0.1` only, Host and Origin checks, `pageOrigins`        | access      | `sigo-daemon` | 3     | workbench-contract (D), terminal-data-channel, files-channel (D)   |
| Local workbench assets, shell transform, diagnostic page if missing | environment | `sigo-daemon` | 3     | sigo-cli (D), local-workbench (I); diagnostic page **No coverage** |
| `/api/local/session` single-use token to Local owner cookie         | access      | `sigo-daemon` | 3     | local-workbench, environment-protocol, files-\* (D)                |
| Persisted Local owner credential across restarts                    | access      | `sigo-daemon` | 3     | local-workbench (I)                                                |
| `/api/protocol/hello` (HTTP hello for Web)                          | environment | `sigo-daemon` | 3     | environment-protocol (D)                                           |
| `/preview/` main-origin redirect into Live preview                  | bots        | `sigo-daemon` | 3     | bot-delivery-proof (I)                                             |
| Live preview isolated origin: `/preview/redeem`, `/preview/app/`    | bots        | `sigo-daemon` | 3     | bot-delivery-proof (D for `/preview/app/`, I for redeem)           |

### Local owner routes (`OWNER_ROUTES`)

| Route                                                                 | Caller | Context       | Crate                                 | Stage | E2E coverage                                               |
| --------------------------------------------------------------------- | ------ | ------------- | ------------------------------------- | ----- | ---------------------------------------------------------- |
| `/api/environment` (Desktop reads its local Environment)              | Owner  | environment   | `sigo-daemon`                         | 3     | desktop-host-daemon, desktop-linked-account (I)            |
| `/api/account/link`, `/api/account/link/status`                       | Owner  | environment   | `sigo-daemon` + `sigo-service-client` | 3     | desktop-linked-account, local-login (I)                    |
| `/api/terminal/stage-screenshot` (Desktop screenshot paste)           | Owner  | terminals     | `sigo-daemon`                         | 3     | terminal-file-drop (I)                                     |
| `/api/core`, `/api/core/select`                                       | Owner  | environment   | `sigo-daemon`                         | 3     | workbench-contract (D), desktop-core-choice (I)            |
| `/api/core/log`                                                       | Owner  | environment   | `sigo-daemon`                         | 3     | core-recovery, high-throughput-single-connection (D)       |
| `/api/core/power` (sleep and wake from Desktop)                       | Owner  | environment   | `sigo-daemon`                         | 3     | core-recovery (I)                                          |
| `/api/companion` (Host daemon status)                                 | Owner  | environment   | `sigo-daemon`                         | 3     | workbench-contract, desktop-updates (D)                    |
| `/api/handoff/focus`, `/api/handoff/presence`                         | Owner  | notifications | `sigo-daemon`                         | 3     | workbench-contract (D), desktop-handoff (I)                |
| `/api/access/devices`, `/api/access/devices/{confirm,revoke,restore}` | Owner  | access        | `sigo-daemon`                         | 3     | workbench-contract (D), local-devices, desktop-devices (I) |
| `/api/access/approvals/{approve,deny}`, `/api/access/policy`          | Owner  | access        | `sigo-daemon`                         | 3     | workbench-contract (D), approval (I)                       |
| `/api/access/tickets/{issue,status,cancel}` (Add phone)               | Owner  | access        | `sigo-daemon`                         | 3     | workbench-contract (D), desktop-add-phone, add-device (I)  |

### Trusted device routes (`DEVICE_ROUTES`)

| Route                                         | Context | Crate                          | Stage | E2E coverage                                                   |
| --------------------------------------------- | ------- | ------------------------------ | ----- | -------------------------------------------------------------- |
| `/api/grant` (Bootstrap grant enrollment)     | access  | `sigo-daemon` + `sigo-channel` | 3     | bootstrap-grant, approval, device-restore, cross-computer (D)  |
| `/api/ticket` (Add device ticket redemption)  | access  | `sigo-daemon`                  | 3     | local-workbench (D), add-device (I)                            |
| `/api/approval` (pending approval status)     | access  | `sigo-daemon`                  | 3     | approval, pairing, local-devices (D)                           |
| `/api/policy`                                 | access  | `sigo-daemon`                  | 3     | approval, workbench-contract (D)                               |
| `/api/approvals/approve`                      | access  | `sigo-daemon`                  | 3     | bootstrap-grant (D)                                            |
| `/api/approvals/deny`                         | access  | `sigo-daemon`                  | 3     | **No coverage**                                                |
| `/api/devices`                                | access  | `sigo-daemon`                  | 3     | approval, bootstrap-grant, device-restore, viewer-presence (D) |
| `/api/devices/confirm`, `/api/devices/revoke` | access  | `sigo-daemon`                  | 3     | **No coverage**                                                |
| `/api/logout` (device signs itself out)       | access  | `sigo-daemon`                  | 3     | **No coverage**                                                |

### Inbox and push (`INBOX_ROUTES`)

| Route                                        | Caller | Context       | Crate         | Stage | E2E coverage                                                                         |
| -------------------------------------------- | ------ | ------------- | ------------- | ----- | ------------------------------------------------------------------------------------ |
| `/api/inbox`                                 | Both   | terminals     | `sigo-daemon` | 3     | agent-inbox, conversations-bridge, cli-operation-approval, inbox-layout-recovery (D) |
| `/api/inbox/approval` (operation approvals)  | Both   | terminals     | `sigo-daemon` | 4     | cli-operation-approval, cli-terminal-attach (D)                                      |
| `/api/inbox/mark` (read, Remind later, Mute) | Both   | terminals     | `sigo-daemon` | 3     | secure-inbox, desktop-single-service, workbench-contract (D)                         |
| `/api/inbox/preview`                         | Both   | terminals     | `sigo-daemon` | 3     | quick-reply (D)                                                                      |
| `/api/inbox/reply` (quick reply)             | Both   | terminals     | `sigo-daemon` | 3     | quick-reply, conversations-bridge (D)                                                |
| `/api/inbox/open` (from a push alert)        | Both   | notifications | `sigo-daemon` | 3     | notifications (D)                                                                    |
| `/api/push/register`                         | Device | notifications | `sigo-daemon` | 3     | notifications, new-device, inbox-layout-recovery (D)                                 |

`/api/inbox/stream`, `/api/channel/topics/inbox`, and `/api/channel/topics/inbox-display` are listed under [Stream channels](#2-stream-channels).

### Workbench API (`workbench-api.ts`)

| Route                                                     | Context      | Crate         | Stage | E2E coverage                                                               |
| --------------------------------------------------------- | ------------ | ------------- | ----- | -------------------------------------------------------------------------- |
| `/api/terminals` (Terminal directory)                     | terminals    | `sigo-daemon` | 3     | workbench-contract, control-holder, cross-computer, desktop-\* (D)         |
| `/api/layout`, `/api/layout/edit` (layout intents)        | layout       | `sigo-daemon` | 3     | layout-sync, pane-drag, split-resize, space-lifecycle, command-palette (D) |
| `/api/worktrees/catalog`                                  | environment  | `sigo-daemon` | 3     | new-worktree, worktree-entry (I)                                           |
| `/api/worktrees/enter`                                    | environment  | `sigo-daemon` | 3     | worktree-entry (D)                                                         |
| `/api/layout/agent-availability`                          | layout       | `sigo-daemon` | 3     | tab-create-agent (D)                                                       |
| `/api/agents/limits`                                      | model-access | `sigo-daemon` | 3     | bot-model-access (I)                                                       |
| `/api/terminal/rerun`                                     | terminals    | `sigo-daemon` | 3     | workbench-contract (D)                                                     |
| `/api/scratch/summon`, `/api/scratch/remove`              | terminals    | `sigo-daemon` | 3     | scratch-entry, scratch-terminal, scratch-multi-device (I)                  |
| `/api/terminal/snapshot` (finished Terminal screen)       | terminals    | `sigo-daemon` | 3     | terminal-peek (D, Internal)                                                |
| `/api/cli/workbench/catalog`, `/api/cli/workbench/screen` | terminals    | `sigo-daemon` | 4     | cli-secure-cutover (D); cli-workbench, cli-remote-computer (I)             |

Layout intents (golden vectors in stage 2): `create-terminal` with launches `shell`, `command`, `agent-preset`; `split-pane`, `open-file-pane`, `close-pane`, `close-tab`, `rename`, `move-tab`, `resize-split`, `reorder-spaces`, `move-pane`. Covered by layout-intents and create-terminal (Internal) and by the Browser layout specs (I).

### Cross-Computer target routes

These are the target side of the cross-Computer initiator. They are Trusted device only and refuse the Local owner with `device_only`.

| Route                                         | Context     | Crate         | Stage | E2E coverage                                   |
| --------------------------------------------- | ----------- | ------------- | ----- | ---------------------------------------------- |
| `/api/cli/computer/status`                    | environment | `sigo-daemon` | 4     | cli-remote-computer (I)                        |
| `/api/cli/terminal/write`                     | terminals   | `sigo-daemon` | 4     | cli-terminal-write (I)                         |
| `/api/cli/agent/read`, `/api/cli/agent/write` | terminals   | `sigo-daemon` | 4     | cli-agent (I)                                  |
| `/api/runtime/update` (signed remote update)  | environment | `sigo-daemon` | 4     | cli-remote-computer, terminal-data-channel (I) |

### Runtime routes (`BOT_ROUTE_GROUPS`)

All Runtime routes accept both callers. Every row has crate `sigo-runtime` and stage 6; the daemon side of `preview/open` and `preview/wake` belongs to Live preview in `sigo-daemon`, stage 3. The daemon forwards them to the on-demand Runtime and starts it on demand.

| Route group | Routes                                                                                                                             | Context      | E2E coverage                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------- |
| Bots        | `/api/bots`, `create`, `get`, `message`, `stop`, `update`, `delete`, `mark-read`                                                   | bots         | bots, bot-live-reply, bot-model-fix, bot-turn-errors (D); bot-home-right-rail (I)                    |
| Bots        | `documents/get`, `documents/save` (Materials)                                                                                      | bots         | bots (I)                                                                                             |
| Bots        | `tasks`, `tasks/create`, `tasks/update`, `decisions/answer`, `decisions/reply`, `delegated/correct`, `policy/update`, `inbox`      | bots         | bot-tasks-and-decisions, bot-delivery-proof (D for create, update, answer, inbox; I for the rest)    |
| Bots        | `delivery/submit`, `proofs`, `proofs/diff`                                                                                         | bots         | bot-delivery-proof (D for submit, I for proofs)                                                      |
| Bots        | `preview/open`, `preview/wake` (Live preview)                                                                                      | bots         | bot-delivery-proof (I)                                                                               |
| Bots        | `snapshot-key`, `snapshots/publish` (encrypted Relay snapshots)                                                                    | bots         | cloud-environment-integration (I, Internal), cloud-workbench (I)                                     |
| Bots        | `migration/export`, `migration/import` (cloud migration)                                                                           | bots         | cloud-workbench (I, UI only)                                                                         |
| Skills      | `list`, `get`, `toggle`, `fork-official`, `import`, `catalog`, `revocation/preview`, `revocation/execute`                          | skills       | bot-skills (I)                                                                                       |
| Skills      | `save`, `delete`, `export`, `versions`, `checkout/discover`                                                                        | skills       | **No coverage**                                                                                      |
| Connectors  | `list`, `oauth/start`, `oauth/complete`, `grants/set`, `mcp/inspect`, `mcp/save`, `mcp/refresh`, `mcp/approve-drift`               | connectors   | connectors (D for list, I for the rest)                                                              |
| Connectors  | `token/connect`, `disconnect`, `mcp/remove`, `execute`                                                                             | connectors   | **No coverage**                                                                                      |
| Models      | `overview`, `cli/detect`, `slots/update`, `credentials/connect-custom`, `quota/report`, `quota/clear`                              | model-access | bot-model-access, bot-models-page, bot-custom-endpoint, bot-live-reply (D)                           |
| Models      | `credentials/connect`, `custom/models`, `credentials/replace`, `credentials/recheck`, `credentials/disconnect`, `quota`, `sign-in` | model-access | bot-model-access, bot-models-page, bot-custom-endpoint, bot-credential-runtime (I)                   |
| Models      | `credentials/balance`                                                                                                              | model-access | **No coverage**                                                                                      |
| Routines    | `/api/routines`, `get`, `create`, `update`, `toggle`, `delete`, `check-conditions`, `notifications/mute`, `proposals/claim-url`    | routines     | runtime-ondemand (D for create, toggle, check-conditions), bot-routines (D for list, I for the rest) |
| Routines    | `run-now`                                                                                                                          | routines     | **No coverage**                                                                                      |
| Routines    | `webhook/ingest` (local ingest; the Relay webhook path is under Stream channels)                                                   | routines     | **No coverage**                                                                                      |

## 4. CLI command tree

Every command is in crate `sigo`. Tier is the ADR-0063 priority. `-` means the command is outside the ADR-0063 tiers and is scheduled with its owning capability.

| Command                                                       | Tier | Stage | E2E coverage                                                                  | Spec class          |
| ------------------------------------------------------------- | ---- | ----- | ----------------------------------------------------------------------------- | ------------------- |
| `login` (`--token`, `--token-stdin`, `--no-browser`)          | P1   | 4     | cli-account, cli-workspace                                                    | `CLI`               |
| `whoami`                                                      | P1   | 4     | cli-account, token-login                                                      | `CLI`               |
| `logout`                                                      | P1   | 4     | cli-account, cli-workspace                                                    | `CLI`               |
| `status`                                                      | P1   | 4     | sigo-cli, single-instance, daemon-service, cli-api, cli-account               | `CLI`               |
| `doctor` (`--offline`)                                        | P1   | 4     | cli-doctor, daemon-service                                                    | `CLI*`              |
| `daemon run`                                                  | P1   | 3     | every spec through `runHostDaemon`; sigo-cli                                  | `CLI`               |
| `daemon install`, `uninstall`, `start`, `stop`, `restart`     | P1   | 3     | daemon-service                                                                | `CLI`               |
| `daemon status`, `daemon logs`                                | P1   | 3     | daemon-service, desktop-computer-service                                      | `CLI`               |
| `update` (`--bootstrap`, `--install-command`, `--bin-dir`)    | P1   | 3     | terminal-data-channel, cli-remote-computer (with `SIGO_TEST_CLI_UPDATE`)      | `Browser`, `CLI*`   |
| `computer list`, `computer view`                              | P1   | 4     | cli-remote-computer, token-login, cli-workspace                               | `CLI`               |
| `computer connect`                                            | P1   | 4     | cli-remote-computer, cli-terminal-attach, cli-terminal-write                  | `CLI`               |
| `computer update`                                             | P1   | 4     | cli-remote-computer                                                           | `CLI*`              |
| `computer rename`, `computer unlink`                          | P1   | 4     | cli-remote-computer, token-login                                              | `CLI`               |
| `computer link` (`--token`, `--token-stdin`, `--device-code`) | P1   | 4     | token-login, cli-account, cli-doctor, `host-daemon-fixture`                   | `CLI`               |
| `unlink`                                                      | -    | 4     | cli-remote-computer, environment-relay                                        | `CLI*`              |
| `device list`                                                 | P1   | 4     | sigo-cli, cli-agent, cli-remote-computer, token-login                         | `CLI`               |
| `device confirm`, `device deny`                               | P1   | 4     | approval, device-restore, new-device (through `runDevicesAsync`)              | `Browser`           |
| `device approve`, `device revoke`                             | P1   | 4     | cli-agent, cli-remote-computer, cli-terminal-write, sigo-cli                  | `CLI`               |
| `device restore`                                              | P1   | 4     | host-daemon-workers                                                           | `Rewrite`           |
| `device approval`                                             | P1   | 4     | sigo-cli, cli-operation-approval                                              | `CLI`               |
| `completion` and hidden `__complete`                          | P1   | 4     | sigo-cli, cli-agent, cli-workspace                                            | `CLI`               |
| `version`                                                     | -    | 4     | host-daemon-memory-benchmark (helper only)                                    | `Helper`            |
| `overview` (bare `sigo`)                                      | -    | 4     | sigo-cli, cli-agent                                                           | `CLI`               |
| `open` (`--print`)                                            | -    | 4     | sigo-cli, local-workbench, cli-workbench                                      | `CLI`               |
| `start` (foreground alias of `daemon run`)                    | -    | 4     | **No coverage** (local-workbench names it in a title but runs `daemon run`)   | -                   |
| `api <procedure>` (`--yes`)                                   | -    | 4     | cli-api                                                                       | `CLI*`              |
| `inbox` (`--computer`)                                        | P2   | 4     | cli-agent                                                                     | `CLI`               |
| `agent list`, `view`, `reply`, `stop`, `wait`                 | P2   | 4     | cli-agent                                                                     | `CLI`               |
| `terminal list`, `terminal view`                              | P2   | 4     | cli-workbench, cli-remote-computer, cli-terminal-attach                       | `CLI*`              |
| `terminal attach`                                             | P2   | 4     | cli-terminal-attach, sigo-cli                                                 | `CLI*`              |
| `terminal send`, `terminal exec`                              | P2   | 4     | cli-terminal-write                                                            | `CLI`               |
| `space list`                                                  | P2   | 4     | cli-remote-computer                                                           | `CLI*`              |
| `space open` (`--web`, `--print`)                             | P2   | 4     | cli-workbench, cli-remote-computer                                            | `CLI*`              |
| `workspace list`, `use`, `view`                               | P3   | 5     | cli-workspace, workspace-replica-ondemand, cli-web-links                      | `CLI`               |
| `task list`, `view`, `create`, `edit`, `close`, `comment`     | P3   | 5     | cli-workspace, cli-project, workspace-replica-ondemand, cli-web-links         | `CLI`               |
| `document list`, `view`, `create`, `edit` (`--stdin`)         | P3   | 5     | cli-documents, cli-web-links                                                  | `CLI`               |
| `project list`, `view`, `create`, `edit`, `delete`, `restore` | P3   | 5     | cli-project, cli-web-links                                                    | `CLI*`              |
| `chat <agent>` (Chat bridge entry)                            | -    | 3     | conversations-bridge, conversations-bridge-controls                           | `Helper`, `Browser` |
| `--internal-rehearse-migrations` (candidate rehearsal)        | -    | 3     | through `update` in terminal-data-channel and `run-signed-runtime-update.mjs` | `Browser`           |
| `--internal-runtime-cutover` (detached restart handoff)       | -    | 3     | through `update` in terminal-data-channel                                     | `Browser`           |

Cross-cutting CLI contracts that every command must keep: `--json` envelopes with `schemaVersion` (`docs/cli-output.schema.json`, checked by sigo-cli and every `cli-*` spec), stable exit codes, the `usage` error envelope, `SIGO_TOKEN` handling (token-login), CJK-aware completion (cli-agent), offline cached completion (cli-workspace). `NO_COLOR` and `unicode-width` table alignment have **No coverage**.

ADR-0063 lists `config` in P1. It is not implemented in the TypeScript CLI, so it is not a parity item.

## 5. Background jobs

| Job                                                                     | Source                                                      | Context            | Crate                                 | Stage | E2E coverage                                                               |
| ----------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------ | ------------------------------------- | ----- | -------------------------------------------------------------------------- |
| Single-instance lock and holder record                                  | `instance-lock.ts`                                          | environment        | `sigo-daemon` + `sigo-store`          | 3     | single-instance                                                            |
| Startup health file, classified exits, backoff (ADR-0068)               | `startup-health.ts`                                         | environment        | `sigo-daemon`                         | 3     | **No E2E coverage** (unit tests only)                                      |
| Core source watch, selection, reconnect, connection log                 | `daemon-runtime-state.ts`, `CoreSessions`                   | environment        | `sigo-daemon` + `herdr-client`        | 3     | core-recovery, desktop-core-choice, desktop-core-lost                      |
| Agent projection from core events                                       | `daemon-lifecycle.ts` (`agents.run`)                        | terminals          | `sigo-daemon`                         | 3     | agent-inbox, cli-agent                                                     |
| Inbox marks loop (read, Remind later, Mute, snooze re-push)             | `daemon-lifecycle.ts` (`marks.run`)                         | terminals          | `sigo-daemon` + `sigo-store`          | 3     | secure-inbox, notifications, inbox-sidebar                                 |
| Layout watch per core                                                   | `layout-watch.ts`, `workbench-layout-watch.ts`              | layout             | `sigo-daemon`                         | 3     | layout-sync, inbox-navigation                                              |
| Access session watches and immediate revocation                         | `access-session-watches.ts`                                 | access             | `sigo-daemon`                         | 3     | conversations-relay, files-channel, host-daemon-workers                    |
| Relay registration, reconnect after sleep or network change             | `daemon-relay-link.ts`, `relay-worker.ts`                   | relay              | `sigo-daemon` + `sigo-service-client` | 3     | environment-relay, mobile-environment-recovery, relay-experience-budget    |
| Account link polling and relink                                         | `account-link.ts`                                           | environment        | `sigo-daemon` + `sigo-service-client` | 3     | desktop-linked-account, token-login                                        |
| Push notifications: Expo, Service push gateway, encrypted alerts, tails | `daemon-lifecycle.ts` (`notifications.run`)                 | notifications      | `sigo-daemon`                         | 3     | notifications (Helper)                                                     |
| Bot push alerts and iOS Live Activities                                 | `bot-push-alerts.ts`                                        | notifications      | `sigo-daemon` + `sigo-runtime`        | 6     | **No E2E coverage**                                                        |
| Desktop handoff presence and away detection                             | `handoff` module                                            | notifications      | `sigo-daemon`                         | 3     | desktop-handoff                                                            |
| Cloud environment reporter: heartbeat, hibernate, quota exhaustion      | `cloud-reporter.ts`                                         | cloud-environments | `sigo-daemon` + `sigo-service-client` | 3     | cloud-environment-integration (Internal), cli-terminal-attach (Cloud wake) |
| Live preview broker lifetime                                            | `live-preview.ts`, `live-preview-sessions.ts`               | bots               | `sigo-daemon`                         | 3     | bot-delivery-proof                                                         |
| Signed runtime updater, migration rehearsal, restart handoff            | `apps/cli/src/runtime-update.ts`, `update-command.ts`       | environment        | `sigo` + `sigo-daemon`                | 3     | terminal-data-channel, cli-remote-computer                                 |
| Workspace replica sync, live subscriptions, idle pause                  | `workspace-replica-sync.ts`, `workspace-replica-live.ts`    | workspaces         | `sigo-daemon` + `sigo-service-client` | 5     | workspace-replica-ondemand, cli-workspace                                  |
| Workspace replica outbox                                                | `workspace-replica-outbox.ts`                               | workspaces         | `sigo-daemon` + `sigo-store`          | 5     | cli-workspace, cli-documents, workspace-replica-ondemand                   |
| Runtime wake scheduler and idle exit                                    | `runtime-wake-scheduler.ts`, `runtime-supervisor-demand.ts` | bots               | `sigo-daemon` + `sigo-runtime`        | 6     | runtime-ondemand                                                           |
| Bot run supervisor (herdr-core Runs, OSC 7501, delegated answers)       | `bot-run-supervisor.ts`, `bot-run-worktrees.ts`             | bots               | `sigo-runtime`                        | 6     | bot-tasks-and-decisions                                                    |
| Coding plan sign-in terminals                                           | `coding-plan-sign-in.ts`                                    | model-access       | `sigo-runtime`                        | 6     | bot-model-access                                                           |
| Model access quota windows and credential sync                          | `model-access-runtime.ts`                                   | model-access       | `sigo-runtime`                        | 6     | bot-model-access, bot-credential-runtime                                   |
| Routines scheduler and repository conditions                            | `routines-runtime.ts`, `routines-repository-conditions.ts`  | routines           | `sigo-runtime`                        | 6     | runtime-ondemand, bot-routines                                             |
| Routines Relay webhook registration and mailbox drain                   | `routines-relay-webhooks.ts`                                | routines           | `sigo-runtime`                        | 6     | runtime-ondemand                                                           |
| Encrypted Bot snapshot publisher (hot window, R2 archive pages)         | `bot-snapshots.ts`                                          | bots               | `sigo-runtime`                        | 6     | cloud-environment-integration (Internal), cloud-workbench                  |
| Skills sync                                                             | `bot-runtime.ts`                                            | skills             | `sigo-runtime`                        | 6     | bot-skills                                                                 |

## 6. Subsystems added by the ADR-0072 review

The review added these subsystems to the rewrite scope. Each row points to the capabilities above.

| Subsystem                            | TypeScript source                                                                                                                            | Capabilities                                                                                                    | Crate                   | Stage | Coverage and gaps                                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------- | ----- | ------------------------------------------------------------------------------------------------------------ |
| Conversations, including Chat bridge | `apps/host-daemon/src/conversations-channel.ts`, `contexts/conversations/src/server/` (Claude and Codex transcript feeds, ACP bridge, hooks) | Conversations channel and its 10 operations; `sigo chat`; Claude, Codex, and ACP agents                         | `sigo-daemon`, `sigo`   | 3     | conversations-\*, desktop-chat. Gap: `image_cancel`.                                                         |
| Files                                | `apps/host-daemon/src/files-channel*.ts`, `contexts/files/src/server/` (watch, Git changes, diff, path index, remote machine poller)         | Files channel and its 13 operations                                                                             | `sigo-daemon`           | 3     | files-\*. Eight protocol suites are `Internal` and must move to the executable.                              |
| Live preview                         | `live-preview.ts`, `live-preview-proxy.ts`, `live-preview-sessions.ts`, `live-preview-http.ts`                                               | Isolated loopback origin, grant redemption, `/preview/` routes, `preview/open` and `preview/wake`, Relay frames | `sigo-daemon`           | 3     | bot-delivery-proof. Gap: Remote Live Preview over Relay frames.                                              |
| Notifications                        | `contexts/notifications/src/`, `bot-push-alerts.ts`, `inbox-api.ts`                                                                          | Push registration, encrypted alerts, Inbox open, snooze re-push, handoff, Bot alerts, Live Activities           | `sigo-daemon`           | 3     | notifications, quick-reply, desktop-handoff. Gaps: Bot alerts, Live Activities.                              |
| Cloud environment hosting            | `cloud-reporter.ts`, `SIGO_CLOUD_ENVIRONMENT`, `getNextScheduledWakeAt`                                                                      | Heartbeat, hibernate, quota exhaustion flush, next wake for `CloudEnvironmentDO`                                | `sigo-daemon`           | 3     | cloud-environment-integration is `Internal`; cli-terminal-attach covers Cloud wake through the executable.   |
| Cross-Computer initiator             | `remote-computer*.ts`, `cli-*-remote.ts`, `cli-terminal-relay.ts`, `apps/cli/src/computer-remote.ts`                                         | `remoteComputer` procedure, CLI target routes, CLI Relay attach records                                         | `sigo` + `sigo-channel` | 4     | cli-remote-computer, cli-agent, cli-terminal-write, cli-terminal-attach.                                     |
| Agent context and approval           | `agent-context.ts`, `process-identity.ts`, `native-caller.ts`, `operation-approvals.ts`, `contexts/terminals/src/operation-approval.ts`      | Caller attribution by PID and start time, fail closed, Inbox Request with Request ID, `/api/inbox/approval`     | `sigo-daemon` + `sigo`  | 4     | cli-operation-approval, cli-terminal-attach. Gap: unattributable caller fails closed.                        |
| Coding plan adapters                 | `packages/pi-brain-adapter/` (subscription CLI providers, CLI turn supervision, compaction), `coding-plan-sign-in.ts`                        | Claude, Codex, Antigravity subprocess sessions, session cursors, sign-in terminals                              | `sigo-runtime`          | 6     | bot-live-reply, bot-turn-errors, bot-model-access, bot-model-fix. Gap: session resume after Runtime restart. |
| MCP                                  | `contexts/connectors/` (MCP client, frozen manifests, drift), `packages/pi-brain-adapter/src/cli-mcp-bridge.ts`                              | `connectors/mcp/*` routes, MCP bridge for coding plan subprocesses                                              | `sigo-runtime`          | 6     | connectors. Gaps: `mcp/remove`, `execute`.                                                                   |

## 7. E2E runnability

All 232 Playwright specs in `tooling/tests` are classified below (`gallery.spec.ts` is excluded by the Playwright config).

**`CLI`, runnable with `SIGO_TEST_CLI` before the client switch (11):** `cli-account`, `cli-agent`, `cli-documents`, `cli-terminal-write`, `cli-web-links`, `cli-workspace`, `daemon-service`, `sigo-cli`, `single-instance`, `token-login`, `workspace-replica-ondemand`. `cli-account` and `cli-web-links` open the Web sign-in and Workspace pages, which talk only to the Service. As of SIGO-826, `cli-account` (all 2 tests) and the 6 non-daemon tests of `token-login` pass with `SIGO_TEST_CLI` pointing at the Rust binary; the 7th test in `token-login` (`compiled Computer commands distinguish this Computer from other account links`) depends on `sigo daemon run`, `computer list`/`view`/`rename`/`unlink`, and `device` commands (Stage 4).

**`CLI*` (6):**

| Spec                  | Tests that need another class                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `cli-api`             | The malformed-response test serves a fake TypeScript oRPC socket (`startProtocolSocket`): `Internal`.                                 |
| `cli-doctor`          | The incompatible-protocol test serves a fake TypeScript oRPC socket: `Internal`.                                                      |
| `cli-project`         | One test opens the TypeScript Replica store (`openWorkspaceReplicaStore`): `Internal`.                                                |
| `cli-remote-computer` | The Space test opens the Local workbench in a browser: `Browser`. The update test needs `SIGO_TEST_CLI_UPDATE` (a second Rust build). |
| `cli-terminal-attach` | Agent attach approves through `/api/inbox` with `environment-client.ts`: `Helper`. Imports the TypeScript socket path helper.         |
| `cli-workbench`       | The `space open` handoff loads the Local workbench page: `Browser`.                                                                   |

**`Helper` (11):** `add-device`, `agent-inbox`, `conversations-bridge`, `conversations-claude`, `conversations-relay`, `high-throughput-single-connection`, `host-daemon-memory-benchmark`, `mobile-environment-recovery`, `notifications`, `quick-reply`, `runtime-ondemand`. `runtime-ondemand` also imports the TypeScript Bot store path.

**`Internal` (13):** `cloud-environment-integration`, `create-terminal`, `files-agent-write`, `files-changes`, `files-channel`, `files-diff`, `files-offline`, `files-remote-machine`, `files-search`, `files-watch`, `layout-intents`, `terminal-peek`, `workbench-contract`. The `files-*` and `terminal-peek` specs also contain `Browser` or `Desktop` tests that use the executable. `create-terminal` and `layout-intents` call the TypeScript layout code against a real core and should become layout intent golden vectors. `workbench-contract` runs the same cases over an in-process loopback daemon, an in-process Desktop transport, and the Relay.

**`Rewrite` (1):** `host-daemon-workers`. Keep its guarantees (Runtime crash isolation, CLI revoke fences a live Relay stream, a full restart preserves the trusted Relay terminal and the original core PTY) and drop worker-generation mechanics.

**`Retire` (1):** `cli-secure-cutover`. It verifies the TypeScript Secure channel v1 to v2 cutover. ADR-0072 has no backward compatibility.

**`Browser` (107):** `account-deletion`, `approval`, `bootstrap-grant`, `bot-credential-runtime`, `bot-custom-endpoint`, `bot-delivery-proof`, `bot-home-right-rail`, `bot-live-reply`, `bot-model-access`, `bot-model-fix`, `bot-models-page`, `bot-routines`, `bot-skills`, `bot-tasks-and-decisions`, `bot-turn-errors`, `bots`, `cli-operation-approval`, `click-feedback`, `cloud-workbench`, `command-palette-search`, `connectors`, `control-holder`, `conversations-bridge-controls`, `conversations-claude-ui`, `conversations-stop`, `cross-computer-desktop-history`, `cross-computer-desktop-peek`, `cross-computer`, `cross-origin-isolation`, `device-login`, `device-restore`, `environment-protocol`, `environment-relay`, `external-resize`, `files-pane`, `files-peek`, `files-send-and-actions`, `files-terminal-links`, `idle-cpu`, `idle-zero-wake`, `inbox-layout-recovery`, `inbox-navigation`, `inbox-space`, `input-receipt`, `kitty-graphics`, `kitty-replies`, `layout-flat-mount`, `layout-sync`, `local-devices`, `local-environment`, `local-login`, `local-presentation`, `local-switch`, `local-workbench`, `machine-spaces`, `machine-target-isolation`, `new-device`, `new-worktree`, `observe-navigation-relay`, `observe-navigation`, `observe`, `pairing`, `palette-more-items`, `palette-task-search`, `pane-chrome`, `pane-drag-motion`, `pane-drag`, `pane-states`, `personal-access-tokens`, `presize`, `prewarm-computers`, `real-machine`, `relay-experience-budget`, `relay-image-paste`, `relay-local-presentation`, `scale-click`, `scratch-entry`, `scratch-multi-device`, `scratch-terminal-main`, `scratch-terminal-root`, `scratch-terminal`, `secure-inbox`, `self-host`, `single-canvas`, `space-repository`, `space-switch-browser`, `space-worktree-groups`, `spaces-by-computer`, `split-resize`, `tab-label`, `take-in-channel`, `terminal-appearance`, `terminal-data-channel`, `terminal-history-boundary`, `terminal-screen-reader`, `terminal-viewport`, `web-unified-recovery`, `workbench-dom-budget`, `workbench-focus`, `workbench-routes`, `workspace-task-collab`, `workspace-task-detail`, `workspace-tasks-acceptance`, `workspace-tasks`, `workspaces`, `worktree-entry`, `write-outcome-unknown`.

**`Desktop` (72):** `command-palette-navigation`, `command-palette`, `core-recovery`, `core-slow-directory`, `cross-computer-desktop-access-approval`, `cross-computer-desktop-access`, `cross-computer-desktop`, `desktop-account-relay`, `desktop-add-phone`, `desktop-agent`, `desktop-appearance`, `desktop-chat`, `desktop-cli-host-daemon`, `desktop-computer-service`, `desktop-core-choice`, `desktop-core-lost`, `desktop-devices`, `desktop-directory-events`, `desktop-handoff`, `desktop-host-daemon`, `desktop-hosting`, `desktop-linked-account`, `desktop-local-presentation`, `desktop-login-item`, `desktop-managed-host-daemon`, `desktop-package`, `desktop-pane-font`, `desktop-process-isolation`, `desktop-redraw`, `desktop-self-host`, `desktop-shortcuts-settings`, `desktop-shortcuts`, `desktop-signed-out-account`, `desktop-single-service`, `desktop-tab-cache`, `desktop-terminal-file-links`, `desktop-terminal-paste-key`, `desktop-terminal-resize`, `desktop-tui-continuity`, `desktop-update-prompts`, `desktop-updates`, `desktop-window-placement`, `desktop`, `inbox-sidebar`, `key-latency`, `keyboard-backup`, `keyboard-binding`, `machine-image-paste`, `project-design`, `project-documents`, `shortcut-diagnostic`, `space-lifecycle`, `space-switch-window`, `tab-create-agent`, `terminal-clipboard`, `terminal-file-drop`, `terminal-file-upload`, `terminal-keyboard-access`, `terminal-option`, `terminal-peek-sizing`, `terminal-scene-continuity`, `terminal-search`, `terminal-viewer-split`, `terminal-writer-split`, `viewer-presence`, `workbench-layout-keys`, `workbench-navigation`, `workspace-projects-acceptance`, `workspace-projects-perf`, `workspace-projects`, `workspace-task-projects`, `worktree-entry-desktop`.

**`Not daemon` (9):** `account-routes`, `accounts`, `core-fixture`, `desktop-sign-in-web`, `last-used-provider`, `motion`, `playwright-evidence`, `project-deletion`, `project-overview`.

Two fixtures model TypeScript internals that the Rust daemon replaces. `worker-upgrade-fixture.ts` (`stageWorkerRelease`) writes the TypeScript runtime store layout and is used by cli-agent, cli-workspace, and runtime-ondemand. `host-daemon-fixture.ts` reads the TypeScript instance lock record. Point both at the Rust state directory and runtime store in stage 3, without changing the specs.

The Vitest suites in `apps/host-daemon/test` and `apps/cli/test` exercise TypeScript modules in process. They are not parity evidence and are deleted at cutover. Behaviors they cover that no E2E spec covers are listed below.

## 8. Coverage gaps and proposed black-box cases

Capabilities with no E2E coverage, and the black-box case to add before the TypeScript implementation is deleted. Prefer the `CLI` class so the case runs before the client switch.

| Capability                                                                                         | Proposed case                                                                                                                                                        | Class     |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Startup health, classified exits, backoff                                                          | Start a managed daemon with a corrupt store; `sigo doctor` reports the degraded module, code, and recovery command; backoff grows.                                   | `CLI`     |
| Local workbench diagnostic page                                                                    | Start `sigo daemon run` with `SIGO_WEB_ASSETS` pointing at an empty directory; the page is the diagnostic page and `sigo terminal view` still works.                 | `CLI`     |
| `sigo start`                                                                                       | Extend sigo-cli: `sigo start` prints the same listener line as `sigo daemon run`.                                                                                    | `CLI`     |
| `NO_COLOR` and wide-character tables                                                               | Extend sigo-cli: with `NO_COLOR` no escape sequences appear; `agent list` columns align with CJK and Emoji names.                                                    | `CLI`     |
| Agent context fails closed                                                                         | Extend cli-operation-approval: an Agent context caller whose identity cannot be attributed gets `caller_identity_unavailable` and no write.                          | `CLI`     |
| Trusted device `/api/approvals/deny`, `/api/devices/confirm`, `/api/devices/revoke`, `/api/logout` | A Trusted device over the Secure channel denies a pending device, confirms and revokes another device, then signs itself out; `sigo device list` reflects each step. | `Helper`  |
| Inbox display topic                                                                                | Subscribe to `inbox-display` over the Relay and assert ordered rows match `sigo inbox` while the Computer goes offline and back.                                     | `Helper`  |
| Conversations `image_cancel`                                                                       | Start an image upload in conversations-claude and cancel it; the transcript gets no image and the channel stays open.                                                | `Helper`  |
| Remote Live Preview over Relay frames                                                              | Open a Bot Live preview from a Trusted device through the Relay; the preview loads without a loopback connection.                                                    | `Browser` |
| Bot push alerts and Live Activities                                                                | Extend notifications: a Bot Decision card and a Routine hit produce encrypted alerts and a Live Activity update at the fake push gateway.                            | `Helper`  |
| Skills `save`, `delete`, `export`, `versions`, `checkout/discover`                                 | Create, edit, version, export, and delete a Skill through the Runtime routes; discover a Skill from a checkout.                                                      | `Helper`  |
| Connectors `token/connect`, `disconnect`, `mcp/remove`, `execute`                                  | Connect a token Connector, execute a tool, disconnect it, and remove an MCP server; grants disappear.                                                                | `Helper`  |
| Models `credentials/balance`                                                                       | Query a credential balance against the fake model provider.                                                                                                          | `Helper`  |
| Routines `run-now` and local `webhook/ingest`                                                      | Run a Routine immediately and ingest a local webhook; both record exactly one run.                                                                                   | `Helper`  |
| Coding plan session resume                                                                         | Kill the Runtime during a multi-turn Bot conversation; the next turn resumes the provider session instead of resending history.                                      | `Helper`  |
| Bot migration export and import                                                                    | Export Bots from one Computer and import them on another through the routes, not only the UI.                                                                        | `Helper`  |

ADR-0072 also introduces behaviors with no TypeScript equivalent. Add these cases in the stage that delivers them:

| Behavior                                                   | Proposed case                                                                                                                          | Class     | Stage |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------- | ----- |
| Restart resumes clients without a reconnect notice         | `sigo terminal attach` stays attached across `sigo daemon restart` while the probe writes; no gap, no duplicate, under 100 ms locally. | `CLI`     | 3     |
| Local workbench stays signed in after restart              | Already covered by local-workbench; keep it in the stage 3 gate.                                                                       | `Browser` | 3     |
| Pins and Done or Idle shared with Herdr App through labels | Set `herdr.pinned` and `herdr.seen` with `hc`; `sigo agent list` and `sigo inbox` reflect them, and Sigo writes are visible to `hc`.   | `CLI`     | 7     |
| Installer removes the old TypeScript service               | Install a TypeScript `sh.sigo.daemon.*` service, then install Rust; only the Rust service remains and the Computer quota is unchanged. | `CLI`     | 8     |
| Runtime never starts without a Bot or Routine              | Extend runtime-ondemand: with no Bot or Routine the Runtime process never appears over a full idle window.                             | `Helper`  | 6     |
| Runtime crash does not affect terminals                    | Rewrite of host-daemon-workers: kill the Runtime during sustained terminal output; local and Relay streams continue byte for byte.     | `Helper`  | 6     |
| Degraded module reporting in `hello` and `sigo doctor`     | Corrupt one Connector credential; only that Connector reports reauthorization and every other module stays healthy.                    | `CLI`     | 3     |
| herdr-core newer than the pinned version                   | Run cli-agent and cli-terminal-attach against a core that returns unknown enum values and fields.                                      | `CLI`     | 2     |

## 9. Intentionally not carried over

- The TypeScript worker model: `--internal-worker` roles (access, streams, relay, runtime, replica, auxiliary), their `/health` routes, worker generations, and the internal Runtime routes `/preview-http` and `/preview-relay`. ADR-0072 replaces them with one resident process and one on-demand Runtime process.
- The Secure channel v1 to v2 cutover path and its tests.
- Reading or migrating any TypeScript daemon state. Users link their Computers and approve their devices again.
- The oRPC native protocol and the JSON HTTP route shapes. The Rust daemon keeps their behavior, not their wire format.

## 10. Post-Cutover `origin/main` Reconciliation (`178330c2..d91f2357`)

Before deleting `apps/cli`, `apps/host-daemon`, and `packages/hc-rpc` in `SIGO-874`, all single sources listed in [Method](#method) (`nativeProtocolContract`, HTTP route tables, stream channels, CLI command tree, background jobs, and context server code) were diffed across `178330c2..82596c27` (`main` HEAD), and then re-audited through `origin/main` HEAD `d91f2357` during the `origin/main` integration merge on `feat/sigo-818-rust-rewrite`.

### Reconciled in Rust (`feat/sigo-818-rust-rewrite`)

- **macOS LaunchAgent interactive QoS (`82596c27`)**: `crates/sigo-daemon/src/service.rs` writes `<key>ProcessType</key><string>Interactive</string>` on macOS LaunchAgents and repairs legacy definitions via `ensure_interactive_definition` on `install`, `start`, and `restart`.
- **Idempotent legacy cutover (`SIGO-874`, ADR-0072)**: Rust `sigo daemon install` and `sigo update --bootstrap` idempotently unregister legacy TypeScript `sh.sigo.daemon.*` LaunchAgents (macOS) and systemd user units + `default.target.wants` symlinks (Linux) without affecting `sh.sigo.host.*` services or Computer quota, and print clear `sigo computer link` / `sigo device approve` guidance.
- **Hidden couplings migrated and deleted**: `apps/relay`, `apps/desktop`, `tooling/dev`, `tooling/check/measure-cli-completion.mjs`, `contexts/environment`, and all `SPEC_SERVER_IMPORT_ALLOWLIST` E2E specs were migrated off `apps/cli`, `apps/host-daemon`, and `packages/hc-rpc`; `SPEC_SERVER_IMPORT_ALLOWLIST` and all protocol build switches (`VITE_SIGO_DAEMON_PROTOCOL`, `EXPO_PUBLIC_SIGO_DAEMON_PROTOCOL`, `SIGO_TEST_DAEMON_PROTOCOL`) were deleted.
- **Documents v4 (`SIGO-787`..`SIGO-800`, `94d65e80` et al.)**: `blockId`-addressed CLI document edits (`sigo document edit --block ...`), `delete` / `restore` / `trash` commands, and workspace replica document sync ported into `crates/sigo`, `crates/sigo-daemon`, and `crates/sigo-store`.
- **Sub-tasks & task labels/explainers audit (`178330c2..d91f2357`)**: Workspace replica sub-task storage (`parent_id`), CLI `task` sub-task flags/rendering, and audit confirming explainer/task-label changes required no extra daemon wire surface.
- **Pane rename layout intent (`e8ed5210`, `94276b5c`, `SIGO-875` / `SIGO-881`)**: `rename-pane` layout intent ported across `layout.proto`, `crates/sigo-daemon/src/layout.rs`, and client codecs.
- **Reconnect takeover diagnostics (`d4364cff`)**: Terminal reconnect takeover timeout and structured diagnostic logging reconciled in `crates/sigo-daemon`.
- **Coding plan choices & Bot `effort` (`5034c6a0`, PR #35)**: `ModelSlotTarget.effort` persistence/validation, `GetOverviewResponse.coding_plan_choices` discovery (`has_efforts`/`efforts`), legacy model ID -> `"default"` normalization, and Claude/Codex/Antigravity CLI effort flags ported into `crates/sigo-runtime` and Web client codecs.
- **Chat / Bot interactive answer & Quick reply keys (`0d704e22`, `bc08d340`, PR #37)**:
  - Quick reply key sequences (`INBOX_QUICK_REPLY_INPUT_KIND_KEYS`, 1..=48 allowlisted keys with 250 ms inter-key pause) in `crates/sigo-daemon/src/agents/inbox_service.rs` and `contexts/terminals/src/client/`.
  - Conversations `answer` op (`AnswerQuestion`, `AnsweredEvent`, `AnswerFailedEvent`), multi-question `ask` (`AskQuestion`, `AskOption.keys`, `MessageEntry.ask`), `PermissionEntry.files` (`files`/`has_files`), Claude `PermissionRequest` hook (`CLAUDE_CHAT_LABEL`), and Codex Plan-mode/async questions in `crates/sigo-daemon/src/conversations/` and `contexts/conversations/src/client/`.
  - Bot Run `read_run_asked` / `press_run_keys`, multi-question `picks` answers, guardrail `approveKeys`/`declineKeys`, `reply_decision` settling open `question` cards with `device_label`, and `!option.typed` push button filtering in `crates/sigo-runtime/src/{tasks,turns}/`, `crates/sigo-daemon/src/notifications/bot_push.rs`, and `contexts/bots/src/client/proto-bots.ts`.

All post-`178330c2` `origin/main` deltas through `d91f2357` have been reconciled and ported into Rust.
