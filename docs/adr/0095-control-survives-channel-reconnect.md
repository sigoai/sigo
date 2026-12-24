---
status: accepted
---

# Control Survives a Secure Channel Reconnect

Date: 2026-12-21. Decided by the agent on delegation from the owner under the brief "best possible user experience, no legacy constraints, no technical debt, large changes welcome, Rust community best practice", and accepted by the owner. Amends [ADR-0016](./0016-size-follows-attention.md) and the takeover guarantees of [ADR-0062](./0062-os-managed-host-daemon.md) and [ADR-0093](./0093-event-driven-desktop-and-idle-release-gate.md).

## Context

A Desktop dev instance against a real core with 68 terminals flickered its whole layout and sent each terminal several `SIGWINCH` per second. One failing feature RPC was classified as transport loss, which closed the Secure channel. The Host daemon released every control lease the moment the channel closed and only output survived its 30 s detach grace. The client then remounted every pane visible with `auto_take`, at an 80x24 placeholder when no measured grid existed, and a visible take preempted any other holder, including a phone. Every reconnect therefore resized running programs twice and could steal control from another device, contradicting **Take control** in [GLOSSARY.md](../../GLOSSARY.md).

## Decision

- **Reconnecting is passive (P1, P2).** Only a Secure channel closing ends a connection generation; a call error never does. On a new generation each pane remounts with its prior visibility, priority and measured grid. Mount always carries a measured grid, observing attaches never apply size control, and nothing but user attention takes control. Hidden panes mount not visible.
- **The holder's lease waits for it (P1).** When a channel closes, the Host daemon keeps each lease the departing device held, with its PTY size and core writer, for a 10 s control grace (the ADR-0083 reconnect grace), keyed by the holder's app instance (a Trusted device and its enrollment, or the local client process on this computer) and terminal. The returning device resumes with a guarded `Take { resume: true }` that checks the terminal instance is unchanged and control did not move. A reconnect inside the grace produces no resize and no input bytes.
- **`Taken` confirms the size (P2).** A guarded take carries the holder's own measured grid, and the Host daemon, which knows the PTY's actual size, answers `Taken` only with the PTY at that grid. It resizes only when the two differ: never for a holder that returns inside the grace unchanged, and once when the grace expired and the PTY fell back to another size. A conflicting take changes nothing. Clients never infer the PTY size from having held control before. _(Added 2026-12-24, SIGO-1270.)_
- **A Host daemon restart is the same case (P3).** Control held before a restart or handoff waits for its holder under the same Control grace, counted from when the new Host daemon serves, and is resumed by the same guarded take; there is no separate restart-resume rule. The handoff state records the holder's identity, so its format version moves with this change (P4).
- **Attention still wins (ADR-0016).** Another device that takes control during the grace gets it immediately; the returning device stays Observing and shows `<Device> just typed`. Expiry releases the lease as today.
- **Contract (P4).** This changes Records semantics, so the terminal records revision moves from 7 to 8 across Host daemon, Desktop, Web, Mobile and CLI in one release train with no compatibility path, under [ADR-0090](./0090-versioned-workspace-sync-contract.md).

## Considered Options

- **Client-only fix**: stop preemption and placeholders but release the lease on close. Rejected: every network blip, sleep or daemon restart still resizes running agents twice.
- **Keep the lease until the device returns**: rejected because a vanished device would block other devices' input-free resizing; a bounded grace with attention override keeps ADR-0016 intact.

## Consequences

Release evidence adds: a phone holding control keeps it across a Desktop reconnect, and a reconnect inside the grace records zero core size events and zero input bytes.
