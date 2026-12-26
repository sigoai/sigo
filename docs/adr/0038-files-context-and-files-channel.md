---
status: accepted
---

# Files: an Environment-Side Read-Only Files Context over One Multiplexed Files Channel

> The sections describing Relay tunnels and the local WebSocket bridge are superseded by the Secure channel. Files retains its Environment-side ownership and binary message contract. See [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md).

Design decision [0081](../design/decisions/0081-files-rail-peek-and-file-pane.md) adds a Files rail, a peek, and file panes. Files live on the Environment, not on the viewing device, and Web, Desktop, and later mobile must read them through the same path, often over the Relay. Facts verified on 2026-12-07:

- `herdr-core` 0.1.23 has `file.read` (text only, by line, 8 MB cap, `on` for machine targets) and `machine.exec` (argv, 8 MB stdout, 60 s), but no directory listing, stat, byte read, or watch.
- Companion has no generic RPC. Every relayed request opens its own HPKE tunnel (handshake per request), carries at most 4 KiB, and must match `^/api/[a-z]+(/[a-z]+){0,2}$`. Long-lived binary traffic already exists only as the terminal data channel tunneled by `contexts/relay/src/records-tunnel.ts` ([ADR-0028](./0028-local-terminal-presentation.md)).
- Repository projection ([ADR-0009](./0009-repository-projection.md)) forbids `git status`. The Changes view ([0038](../design/decisions/0038-changes-view.md)) is designed but not built. `apps/companion/src/routines-runtime.ts` runs `git status` without the ADR-0009 hardening.
- SIGO-414/415/416 (branch `feat/sigo-414`) detect paths and per-row output directories in `packages/terminal-view` and the Ghostty wasm patch, but resolve them in the Electron main process and only for this computer.
- `docs/domain-model.md` excluded `files` and `diff` contexts from v1.

## Decision

- **New shared context `contexts/files`**, served by Companion ([ADR-0014](./0014-one-environment-service-per-computer.md)). It is the only reader of worktree contents and working-tree changes. The Changes view reads from it too, so there is no separate `diff` context.
  - `/contract`: Files channel frames and Zod schemas, path normalization, text and binary classification, line windows.
  - `/server`: a `WorktreeSource` port with `LocalWorktreeSource` (Node `fs`, hardened Git, `@parcel/watcher`) and `MachineWorktreeSource` (core `machine.exec` and `file.read` with `on`). Above the port sits one read service that enforces Files roots, limits, single-flight, and rate limits.
  - `/client`: the React-free Files channel client (request multiplexing, cancellation, reconnect), the tree model with per-root state, filter and changed-only projections, prefetch policy, and the offline snapshot port. Web, Desktop, and mobile share it ([ADR-0039](./0039-files-client-stack-and-file-pane-layout.md)).
  - `/headless`: React hooks over `/client`, with no DOM or React Native imports.
  - It depends on `terminals/contract` (`TerminalReference`, working directory) and `environment/contract` (repository and checkout); `files/server` additionally imports `@sigo/environment/server` solely for the shared hardened Git runner and `CoreMachineTarget` port. Nothing depends back on it except client shells and Companion.
- **Files root**: a request never names a directory. It names a terminal, and the server resolves the Git top level of that terminal's working directory, or the directory itself outside a repository, into an opaque root handle. Every other request carries that handle plus a root-relative path.
- **One Files channel per (client, Environment)**: a long-lived binary channel at `/api/files/channel` (subprotocol `sigo.files.v1`). It uses loopback WebSocket for local workbenches and a `MessagePort` from the hosted Companion on Desktop. Over the Relay it uses the same end-to-end encrypted streaming tunnel as terminal records. `records-tunnel` is generalized into a payload-agnostic streaming tunnel that serves both channels. No per-request tunnels, so hover prefetch costs no handshake.
  - Frames are `{ id, op }` JSON headers validated with Zod, optionally followed by raw bytes. There is no base64.
  - Operations: `root.open`, `dir.list`, `file.read`, `file.diff`, `search`, `watch`, `cancel`.
  - Every operation has a request id, is cancellable, and carries a server-side deadline (`dir.list` 5 s, `file.read` 5 s, `file.diff` and status 10 s). The client cancels on abandon, such as when the pointer leaves a row before the prefetch resolves.
  - Content streams in 64 KiB chunks after a first metadata frame (size, kind, line count, truncation, Git state). The peek renders its shell from that first frame.
  - At most 8 operations run concurrently per channel. Further requests queue in priority order: visible pane > peek > prefetch.
- **Working-tree changes revise ADR-0009**. Repository projection stays ref-only and cheap. The Files context computes working-tree changes per Files root, only while at least one client watches that root (rail open, file pane, or Changes view visible).
  - Status: `git --no-optional-locks status --porcelain=v2 -z --untracked-files=all --no-renames`.
  - Line counts: `git diff --numstat -z HEAD`.
  - Per-file diff: `git diff --no-ext-diff --no-textconv --no-color -U3 HEAD -- <path>`, with untracked files synthesized as added.
  - All Git calls go through one shared hardened runner: `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c diff.external= -c core.pager=cat`, `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`, `execFile`, timeouts. Repository projection, routines, and Bot diff capture move to the same runner. The runner also passes `-c safe.bareRepository=explicit`, turns off the content filters and config-defined hooks of the repository, never fetches a missing object, and does not look at changes inside submodules (`SIGO-1260`). Filters in the user's global config still run.
  - Throttling: single-flight per root, 300 ms trailing debounce on watcher events, at most one status run per second per root. A timeout yields "changes unavailable" and the previous result stays. Status never runs for roots nobody watches.
- **Ignored files are classified per listed directory**: each `dir.list` pipes the child names to `git check-ignore -z --stdin`. Ignored state is never computed for the whole tree.
- **Directory listing is lazy and compacted on the server**: `dir.list` returns one directory and follows single-child folder chains (up to 10 levels) so the client can merge them without extra round trips. At most 5,000 entries per directory, with a truncation flag.
- **Filter runs on the server**: each root keeps an in-memory path index (`git ls-files -z --cached --others --exclude-standard`, or a bounded walk outside repositories), invalidated by the watcher. `search` returns matches with their ancestor folders, at most 2,000, streamed, cancellable, and debounced by the client. "Changed files only" is built from the change set and needs no listing.
- **Watching (local)**: one recursive `@parcel/watcher` subscription per watched root, reference-counted across clients. It ignores `.git/objects`, `.git/logs`, and the root's ignored directories (from `git ls-files --others --ignored --exclude-standard --directory`), but keeps `.git/index`, `HEAD`, and refs. Events are coalesced into per-directory `changed` notices and change-set deltas on the `watch` stream.
- **Machine targets**: there is no watcher. `MachineWorktreeSource` re-reads status and the open file every 2 s, only while a client watches that root and the device is visible. Listings come from Git (`ls-files`), so v1 supports repository roots on Remote machines; non-repository roots there show "Not available on remote machines". Text uses core `file.read`. Images use `machine.exec` with argv `["cat", path]` on POSIX targets; image preview is unavailable on Windows remote machines. Upstream `herdr-core` is asked for `file.list`, `file.stat`, byte reads, and `file.watch`. When it ships, only this adapter changes.
- **Agent writing signal**: a file is marked as being written by an agent when the watcher (or machine polling) reports it changed while an agent terminal whose working directory lies inside that Files root is `In progress` in core status. The mark lasts 4 s after the last change and names that agent when exactly one qualifies. Transcript tool calls ([ADR-0012](./0012-chat-view-from-agent-transcripts.md)) may sharpen attribution later. They are not required, because they cover only Claude Code on this computer. Lines just written are found on the client by diffing the previous and the new version of the open file.
- **Access**: Files operations require an authenticated local owner or trusted device with an `observe` proof, like terminal observation. A trusted device can already control every terminal on that Environment, so reading the Environment user's files grants no extra power. A separate Files permission would add friction without adding safety. Machine targets inherit host authorization ([ADR-0024](./0024-machine-target-inherits-host-authorization.md)).
- **Path safety**: the server rejects absolute paths, `..` segments, NUL and control characters in root-relative paths. It resolves `realpath` and refuses targets outside the root. Symlinks are listed as symlinks. They open only when their real target stays inside the root.
- **Terminal paths**: a path clicked in a terminal is resolved on the Environment against that terminal's per-row output directory (SIGO-416). Paths outside every Files root may still be peeked on the Environment because they came from the user's own terminal output. Resolution moves from `apps/desktop/src/terminal-files.ts` into `files/server`. The Desktop Host keeps only `shell.openPath` and Reveal in Finder for this computer.
- **Sensitive files**: files matching `.env*`, `*.pem`, `*.key`, `id_*`, `*.p12`, `.npmrc`, and `.netrc` are listed normally but never prefetched or cached. Their content loads only after an explicit open.
- **Limits**: text over 512 KiB returns its first 2,000 lines with the total line count, and no diff. Images (png, jpeg, gif, webp, svg as an image) up to 8 MiB. Binary files return metadata only. Classification sniffs magic bytes (`file-type`) and NUL bytes (`isbinaryfile`), never the extension alone.

## Considered options

- **Put Files in `environment`**: that context owns cheap, event-driven ref metadata. Adding trees, contents, diffs, and watchers would undo ADR-0009's intent. Rejected.
- **Ask `herdr-core` to own Files**: core knows no Git and lacks list, stat, and watch today. It stays an upstream request for machine targets and does not block v1.
- **Per-request HTTP routes over the Relay**: a handshake per request, a 4 KiB body cap, and no server push make hover prefetch and live updates slow. Rejected.
- **Reuse the terminal data channel**: it is bound to one terminal mount, while Files outlives any single terminal. Rejected.
- **`chokidar` v6**: comparable on macOS (FSEvents through recursive `fs.watch`), but `@parcel/watcher` coalesces natively, takes ignore globs at the native layer, and is proven at VS Code scale. Rejected.
- **Whole-tree `git status --ignored`**: walks `node_modules`-scale directories for a dimming hint. Rejected for per-directory `check-ignore`.
- **Agent attribution from transcripts only**: Claude-only, this-computer-only. Rejected as the primary signal.

## Consequences

- ADR-0009 is revised: repository projection still never runs `git status`, while the Files context runs it on demand under the rules above.
- `docs/domain-model.md` gains the `files` context and drops "no `files` or `diff` contexts".
- A native addon (`@parcel/watcher`) ships in Companion for both hosts (Electron utility process and `sigo start`).
- Remote machine roots lose live updates (2 s polling) and non-repository roots until `herdr-core` adds file primitives.
