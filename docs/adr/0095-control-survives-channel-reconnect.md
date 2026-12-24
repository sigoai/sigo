---
status: accepted
---

# Control Survives a Secure Channel Reconnect

Date: 2026-12-21. Decided by the agent on delegation from the owner under the brief "best possible user experience, no legacy constraints, no technical debt, large changes welcome, Rust community best practice", and accepted by the owner. Amends [ADR-0016](./0016-size-follows-attention.md) and the takeover guarantees of [ADR-0062](./0062-os-managed-host-daemon.md) and [ADR-0093](./0093-event-driven-desktop-and-idle-release-gate.md).

## Context

A Desktop dev instance against a real core with 68 terminals flickered its whole layout and sent each terminal several `SIGWINCH` per second. One failing feature RPC was classified as transport loss, which closed the Secure channel. The Host daemon released every control lease the moment the channel closed and only output survived its 30 s detach grace. The client then remounted every pane visible with `auto_take`, at an 80x24 placeholder when no measured grid existed, and a visible take preempted any other holder, including a phone. Every reconnect therefore resized running programs twice and could steal control from another device, contradicting **Take control** in [GLOSSARY.md](../../GLOSSARY.md).

## Decision

- **Reconnecting is passive (P1, P2).** Only a Secure channel closing ends a connection generation; a call error never does. On a new generation each pane remounts with its prior visibility, priority and measured grid. Mount always carries a measured grid, observing attaches never apply size control, and nothing but user attention takes control. Hidden panes mount not visible.
- **The holder's lease waits for it (P1).** When a channel closes, the Host daemon keeps each lease the departing device held, with its PTY size and core writer, for a 10 s control grace (the ADR-0083 reconnect grace), keyed by the holder's app instance (a Trusted device and its enrollment, or the local client process on this computer) and terminal. The returning device resumes with a guarded `Take { resume: true }` that checks the terminal instance is unchanged and control did not move. A reconnect inside the grace produces no input bytes, and no resize when the pane kept its grid. If the pane was resized while its channel was down, or something else moved the PTY, the holder sends exactly one correcting resize.
- **`Taken` states the size (P2).** The Host daemon answers `Taken` with the PTY's actual grid, read back from `herdr-core` after every resize and attach it had queued. The holder compares that grid with its own: it sends nothing when they match and one resize when they differ, whether the grace expired, the pane changed, or another attach moved the PTY. When a later attach disturbs the size of a held terminal, the Host daemon reads the grid again and states it to the holder in an unsolicited control record, and the same rule applies. A conflicting take changes nothing and states no grid. Clients never infer the PTY size from having held control before. _(Added 2026-12-24, SIGO-1270.)_
- **A Host daemon restart is the same case (P3).** Control held before a restart or handoff waits for its holder under the same Control grace, counted from when the new Host daemon serves, and is resumed by the same guarded take; there is no separate restart-resume rule. This includes a graceful stop: the unmount it sends says that the service went away, not that the terminal ended, so the holder keeps its claim, and it resumes even when the stop lasted longer than the grace, as long as nobody else took control. The handoff state records the holder's identity, so its format version moves with this change (P4).
- **A hidden holder resumes when it is seen (ADR-0016).** A pane that remounts while hidden keeps its claim without taking control. When it becomes visible it sends the same guarded take at its own size, unless it saw another viewer in control meanwhile; then it stays Observing. _(Added 2026-12-24, SIGO-1270.)_
- **Attention still wins (ADR-0016).** Another device that takes control during the grace gets it immediately; the returning device stays Observing and shows `<Device> just typed`. Expiry releases the lease as today.
- **Contract (P4).** This changes Records semantics, so the terminal records revision moves from 7 to 8 across Host daemon, Desktop, Web, Mobile and CLI in one release train with no compatibility path, under [ADR-0090](./0090-versioned-workspace-sync-contract.md). Stating the grid in the control record moves it from 8 to 9. The Environment protocol version moves from 1 to 2 with it, so a peer on another revision stops at the hello with `update_client` or `update_daemon`, and Desktop, Mobile and the CLI also refuse a terminal channel whose revision is not exactly theirs. _(Revision 9 added 2026-12-24, SIGO-1270.)_

## Considered Options

- **Client-only fix**: stop preemption and placeholders but release the lease on close. Rejected: every network blip, sleep or daemon restart still resizes running agents twice.
- **Keep the lease until the device returns**: rejected because a vanished device would block other devices' input-free resizing; a bounded grace with attention override keeps ADR-0016 intact.

## Consequences

Release evidence adds: a phone holding control keeps it across a Desktop reconnect, a reconnect inside the grace records zero input bytes, zero core size events for an unchanged grid and exactly one for a changed grid, and a Desktop that held control regains it after the Host daemon was stopped for longer than the grace.
