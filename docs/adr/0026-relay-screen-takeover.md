---
status: superseded by ADR-0028
---

# Delegated Takeover Inside the Encrypted Screen Tunnel for Relayed Web

> Superseded by [ADR-0028](./0028-local-terminal-presentation.md), which replaces the screen tunnel with a unified binary terminal data channel carrying takeover inline.

When relayed Web took control of a terminal, issuing takeover over a separate encrypted request forced the first keystroke—already arrived at Companion—to wait for the lease. Sending delegated takeover directly inside the established encrypted screen tunnel followed immediately by the user's input let Companion arbitrate and forward writes to Terminal Host in order without a cross-request stall.

## Arbitration and acknowledgments

- In-tunnel takeover is identified by the screen subscription ID and a strictly increasing per-subscription `requestId`, carrying the control-stream ID, control generation, acknowledged visibility generation, and grid dimensions. Companion checks session permissions, stream ownership, target terminal, and visibility via `TerminalControl`'s delegated lease arbitration.
- Every write message in the tunnel belongs to a takeover attempt and keeps its `seq`. Companion forwards writes to Host only when that specific takeover succeeded and its lease remains active (a lease held by another pane in the same session cannot authorize them). High-water `requestId` checks reject stale or duplicate attempts, and segmented inputs deliver once in order within bounded buffering.
- Reuses `/api/terminal/screen/update` (returning `204` on accept) while returning `409 control_changed` conflicts over the compressed downlink stream keyed by `requestId`. Rejected inputs report `unsent` individually and late chunks drop; takeover acks confirm only the lease while Host still reports per-`seq` write outcomes.

## Cancellation and write outcomes

- Inputs proven never submitted to transport—or dropped by Companion/Host before writing—report unsent; complete writes to the core socket report `written`; mid-write socket failures or post-submit disconnects with no ack report unknown outcome.
- Hiding continues obeying visibility generations and parked leases. Cancellation, subscription replacement, or disconnect clears queued inputs/segments and releases only that subscription's lease. Reconnecting starts a new subscription and accepts only fresh user input.

## Protocol versioning and coordinated rollout

Web and Companion negotiated the screen protocol version in the open request and initial downlink handshake alongside the separate Host protocol handshake, stopping with an update prompt on mismatch (`requestId` correlating takeover and `resumeId` correlating snapshots/search). Companion packages shipped before Web within the coordinated cutover window so upgraded Companions rejected old screen opens and upgraded Web rejected unupgraded Companions; rollback reverted the pair while the relay stayed unchanged.
