---
status: accepted (implementation, distribution, and runtime verification superseded by ADR-0072; amended by ADR-0103)
---

# Account-Wide Sigo CLI

> Amended by [ADR-0103](./0103-a-bot-is-a-real-agent-session.md): a Bot uses `sigo` as an agent, and `sigo agent reply` and approvals ask the owner instead of refusing a Bot.

> [ADR-0075](./0075-explainers.md) adds `sigo explainer`. In Agent context, sharing an Explainer or making it public also needs approval, and a request to make it public waits on the service without the two-minute limit.

> [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md) supersedes Implementation and distribution, Runtime verification (SIGO-682), and the Bun details of Platform verification (SIGO-710): the CLI is Rust, ships in a signed archive with the Local workbench assets, and has a 5 ms cold-start budget. Document editing follows [ADR-0069](./0069-documents-architecture.md). Commands, references, output, exit codes, credentials, and Agent context remain in effect.

The Sigo CLI is an account-wide client for people and coding agents. It reaches the account's Computers and Workspaces and installs or manages the local [Host daemon](./0062-os-managed-host-daemon.md). Both applications ship in one `sigo` executable. `sigo daemon run` enters the foreground Host daemon and replaces `sigo start`. `hc` remains the single-core terminal primitive.

## Commands and references

Use `sigo <noun> <verb>` with singular nouns and consistent verbs such as `list`, `view`, `create`, `edit`, `close`, and `delete`. Bare `sigo` prints the local Computer's status, agents in Needs you, and common commands from the daemon cache. Show the cache's age and return without waiting for remote data.

| Phase | Commands                                                                                                          |
| ----- | ----------------------------------------------------------------------------------------------------------------- |
| P1    | `login`, `logout`, `whoami`, `status`, `doctor`, `daemon`, `update`, `computer`, `device`, `completion`, `config` |
| P2    | `inbox`, `agent`, `terminal`, `space`                                                                             |
| P3    | `workspace`, `task`, `document`, `project`                                                                        |
| P4    | `bot`, `routine`, `api`, `--web`                                                                                  |

Generate a shell script with `sigo completion bash`, `sigo completion zsh`, or `sigo completion fish` and source it from the corresponding shell configuration. In Zsh, source it after initializing completions with compinit. Completion uses cached Computer and Agent names and Task identifiers. Zsh and Fish can show Task titles alongside their identifiers. Account-scoped completion is available for the stored CLI sign-in. The cache is populated by successful catalog reads and Workspace replica synchronization.

Use `computer[:target]/space/tab.pane` to address a terminal. `target` names a Machine target linked through `hc machine`. Accept a unique name prefix or short ID. Infer omitted segments from the current `herdr-core` pane and repository directory where possible. An ambiguous prefix is a usage error and lists the matching candidates. A Task uses `<Workspace key>-<n>`. Workspace commands use the default selected by `sigo workspace use`, with `SIGO_WORKSPACE` overriding the stored default and `--workspace` overriding both.

A single argument names the resource the command expects, such as a Computer name, Space name, or terminal pane ID. Use `tab.pane` or `space/tab.pane` to qualify a pane, and keep empty positions when skipping a segment inside a full reference, as in `Studio//Work.Codex` and `Studio/Sigo/.t7`. Percent-encode delimiters embedded in names, such as `%2E` for a dot in a pane name. Exact IDs take precedence over names and prefixes. When a prefix matches multiple resources at a level, use a more specific identifier for that part of the reference.

Pane inference matches the inherited herdr-core socket and terminal address against the local daemon's catalog. Repository inference applies to the exact Git checkout, so two linked worktrees can infer different Spaces. If the user names a Computer and leaves the target empty, use the default core unless the current pane or checkout identifies a target on that Computer.

`terminal attach` starts in Observing and takes control on input per [ADR-0016](./0016-size-follows-attention.md). Use raw stdin and forward `SIGWINCH`. The user's terminal renders the byte stream. On reconnect, keep the session and resume the stream and input through [ADR-0062](./0062-os-managed-host-daemon.md). `terminal send` forwards input and `terminal exec` runs a command. `sigo api <procedure>` uses the same contract and authorization as the corresponding named command.

## Output and interaction

- **Structured output is explicit.** Human output uses readable, CJK-width-aware tables. Every command supports `--json` and includes `schemaVersion` in the structured output. Streaming JSON uses NDJSON. A pipe does not change the output format. Generate and publish JSON Schema from the Zod contracts. Keep progress and spinners on stderr, honor `NO_COLOR`, and paginate long output only when interactive.
- **Exit codes are a stable interface.** Use `0` for success, `1` for a general error, and `2` for usage errors. Publish a fixed table of dedicated domain codes, including missing sign-in, linked account mismatch, Computer offline, and approval required. Return the Request ID in structured output when an operation is awaiting approval.
- **Interaction is opt-in through a TTY.** Prompt with a fuzzy selector when a required resource is missing in a TTY, and return a usage error when non-interactive. Confirm destructive operations in a TTY and require `--yes` to proceed without that confirmation. `--yes` cannot approve an Inbox Request. Suggest corrections for unknown commands. Explain what happened, why, and which command to run next. Show applicable next commands on successful human output.
- **Keep local commands responsive.** Measure cold-start p50 for `sigo status` and `sigo --help` on a fixed CI runner and require at most 100 ms. Dynamic completion uses local caches and targets p50 at most 50 ms. Report the executable size.

## Account credentials and Environment trust

Interactive `sigo login` uses browser PKCE and stores a CLI account credential in the system keychain. A Personal access token explicitly configured for persistent CLI login may also be stored in the keychain as an ongoing account credential. `SIGO_TOKEN` supplies a Personal access token for the calling process in automation and is never persisted. On headless Linux, use the fallback determined by SIGO-710. `sigo whoami` reports the effective Account. `sigo logout` clears the stored CLI credential and the local Workspace replica for that Account and Service. This revises the one-link-only CLI storage decision in [ADR-0050](./0050-personal-access-tokens-for-cli-and-automation.md), which still defines token scope and revocation.

Account sign-in and `sigo computer link` are independent. After interactive sign-in, offer to link an unlinked local Computer. An Environment links to one account. If the CLI credential and local link disagree, report the mismatch and how to resolve it before using the local daemon on behalf of that account.

Local Unix-socket callers are Local owner for their Environment. For remote Computers, the local Host daemon uses the existing Environment key as its device identity, obtains a Bootstrap grant, and enrolls as a Trusted device under the destination Environment's New-device approval policy. Once trusted, it proxies through the Relay under that destination's Access rules. A Personal access token grants account API authority. Remote terminal access still requires device trust. No additional kind of CLI device key is introduced.

## Agent context

The local daemon gets the connecting process's PID from the Unix-socket peer credentials and inspects its ancestry. It correlates that ancestry with `herdr-core`'s known pane and reported agent state. The daemon uses OS and core observations without a process name allowlist or a caller-supplied classification flag.

Agent-context reads proceed with ordinary authorization. An agent-context call to write to another Computer, delete a resource, or approve a device creates an Inbox Request in Needs you. The Request identifies the agent, originating Computer, target, and requested action. The daemon executes the action after a person approves it on any client. Direct calls to the daemon socket pass through the same classification and approval. Cross-Computer writes default to enabled on the CLI Host daemon once this enforcement is available. An explicit `SIGO_ALLOW_REMOTE_WRITES=0` on either Computer service disables CLI writes through it. Guarded operations fail closed when the calling process cannot be attributed. Operation Requests and their executable data are held in the originating daemon for two minutes, with only display facts projected to Inbox. Restarting the daemon expires its pending work.

A human invoking a command inside an agent session, for example through Claude Code's `!` command, is treated as Agent context. Agent-driven input sent to another pane through `hc` can look like human input. Process ancestry cannot distinguish those cases.

The policy adds friction against unintended writes caused by prompt injection. Its threat model excludes adversarial code running as the same OS user. Same-user code may have access to stored account credentials, its inherited `SIGO_TOKEN`, and Environment key material in the state directory. It can bypass the daemon and call the API or Relay directly with those credentials. Access remains responsible for real trust boundaries across users and Environments.

## Workspace data and daemonless operation

The daemon uses the SQLite replica, sequence cursor, outbox, and `mutationId` idempotency model of [ADR-0059](./0059-local-first-workspace-sync.md). Reads are local and work offline. Writes commit locally and wait up to two seconds for server acknowledgment by default. Return `queued: true` on timeout while sync continues. `--no-wait` skips the acknowledgment wait.

Documents use Markdown at the CLI boundary. Editing uses `$EDITOR` or stdin. Capture a base revision, compute block-level changes, and apply only those changes as Yjs operations per [ADR-0060](./0060-yjs-collaborative-rich-text-in-room-objects.md). Preserve blocks Markdown cannot represent and offer **Keep mine** or **Keep theirs** when edits conflict. Workspace role enforcement applies across UI and CLI, including read-only Guest access.

Without a daemon, account and Workspace commands call the HTTP API using the same contract. Operations that require local Environment state or remote Computer access through the daemon fail with guidance to start it.

## Implementation and distribution

Use lazy command loading with `@stricli/core`, `@clack/prompts` for prompts, `node:util` `styleText` for styles, `string-width` for table alignment, and `@orpc/client` with Zod v4 for protocol calls. Verify signed updates with WebCrypto Ed25519. Keep Node 26, Vitest, and tsdown for development. Share the storage contract between the existing Node SQLite driver and the Bun SQLite driver.

Build releases with `bun build --compile --bytecode --format=esm` for macOS and Linux on arm64 and x64. Distribute through Desktop's command installer, a Homebrew tap, and a standalone install script. The executable runs without a system Node installation. Distribution excludes npm. Code-sign and notarize the macOS executable using the existing Apple signing credentials. All end-to-end CLI tests run against the compiled binary with isolated state, core, Service, and Relay as needed.

The protected Desktop release workflow builds the macOS CLI on native arm64 and x64 runners using the Desktop signing environment. Each job uploads a `cli-darwin-<arch>` workflow artifact containing `sigo-darwin-<arch>.zip` with one executable named `sigo`. The binary has the `sh.sigo.cli` Developer ID signing identifier. The embedded filesystem watcher is signed by the same team so the executable can use Hardened Runtime library validation. CI checks the Developer ID signature and Apple's online notarization ticket on the unpacked Mach-O, then runs the CLI and foreground daemon tests from that staging path. The ticket is fetched online for the bare executable.

## Runtime verification (SIGO-682)

Use Bun 1.4.5 for P1. The [runtime spike](../research/sigo-bun-runtime.md) passed SQLite driver parity, Unix-socket oRPC, credential-store operations, and compiled CLI tests with an isolated core on macOS arm64 and Linux arm64. Package the platform-specific native watcher and the Local workbench assets explicitly. The fixed-runner startup budget, x64 testing, release signing, and platform service checks still apply.

## Platform verification (SIGO-710)

The Bun 1.3.14 binary obtained matching PID and UID values from a live accepted Unix socket on macOS (`LOCAL_PEERPID` and `getpeereid`) and Linux (`SO_PEERCRED`). Isolate Bun's private descriptor accessor in the local transport adapter and verify it on the pinned runtime in CI. SIGO-707 verifies the actual WebSocket upgrade path and handles unavailable peer identity before enabling Agent context decisions. A native socket adapter is the fallback if the Bun accessor becomes unavailable. [SIGO-710 platform spike](../research/host-daemon-platform-spike.md)

On headless Linux, use an owner-only credential file when Secret Service is unavailable. The spike observed errors from `Bun.secrets` with libsecret missing and with libsecret installed but no session bus. The file backend requires an owner-only state directory, atomic replacement with a mode-0600 regular file, and deletion on logout. The plaintext can be read by the same UID and privileged users, and backups may include it. A locked or denied keychain request preserves its original error. [SIGO-710 platform spike](../research/host-daemon-platform-spike.md)
