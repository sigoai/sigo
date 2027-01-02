---
status: accepted
---

# One Answer to "Can These Two Talk", and a Computer That Updates When Asked

Date: 2026-12-26. Accepted by the owner on 2026-12-26, under the brief "ultimate user experience, no historical burden, no technical debt, large changes are fine, sound architecture, no over-engineering". Amends [ADR-0084](./0084-web-mobile-contexts-protobuf-contract-cutover.md) (the `proto:breaking` waiver), [ADR-0098](./0098-web-workbench-through-the-relay.md) (when Web is released) and [ADR-0102](./0102-one-chat-state-computed-by-the-host.md) (its consequences for apps and computers of different ages).

A phone showed the terminal of an agent, and in the place of its Chat the sentence "Update Sigo on this computer to read this conversation". Three things were wrong:

1. **Two answers to one question.** ADR-0102 replaced the Chat service without raising the Environment protocol version, so the hello said "compatible" and the Chat then failed with `UNIMPLEMENTED`. Every client had its own `unsupported` state for that.
2. **The sentence could not be followed.** The phone app shipped before any published Desktop had the new Chat.
3. **The person had to go to the computer.** The phone is for the time when they are not there.

## Decision

### The Environment protocol version is the only answer (P2, P4)

- A change that old apps or computers cannot read raises `SUPPORTED_PROTOCOL_VERSIONS` and `environmentHello`. The hello then stops both sides before anything else is tried.
- `pnpm proto:breaking` enforces it. It compares with the last stable Desktop tag, because that is what people run, and because a commit on `main` compared with `main` always passes. A break passes only with a higher version. There are no waivers.
- A client has no state for a single service that the computer does not know. The Chat state `unsupported` is deleted.

### Web is not released before a Desktop that speaks its protocol (P5)

- The automatic Web release reads the version in the Desktop update feed and the protocol of its tag. A tag alone does not count, because its release can have failed.
- TestFlight does not wait (amended by the owner on 2027-01-02). Its builds go to internal testers, and a Desktop release that is stuck must not hold them. `pnpm ship:ios` says after the upload when the published Desktop speaks an older protocol. Such a build cannot open a computer until its Desktop is updated.
- Only Web waits. The API and Relay do not read the Environment protocol, so they go out with every green push (amended 2026-12-29). The Workspace sync contract holds nothing either: the Service serves older versions ([ADR-0090](./0090-versioned-workspace-sync-contract.md)).
- Web goes out by itself after the Desktop release that it waited for.
- Web waits only when production does not speak the new protocol yet. An urgent fix is released by hand with `ahead-of-desktop`.
- The cost: after a raised version, Web comes after Desktop, and the release records keep one commit for the Service and one for Web.

### A device can ask a computer to update (P1)

- `EnvironmentService.RequestUpdate` streams the stages of the update. A trusted device calls it after the hello refused its version, so this call only ever grows. It needs remote writes. The device names no version: the signed update feed decides.
- **The Sigo app does the update**, and brings its Host daemon along ([ADR-0101](./0101-one-os-managed-daemon-that-follows-desktop.md)). The Host daemon passes the request on, repeats the stages, and opens the app when it is closed. It keeps one update at a time, which every device that asks follows.
- The refused hello says `can_update` when all of this is possible, so no client shows a button that cannot work.
- An update that a device asked for does not wait until nobody uses Sigo. Terminals go on in `herdr-core`.
- A client asks an outdated computer again every 10 seconds and opens it when it is ready.

## Considered options

- **Show the terminal in place of a Chat that is too old.** Rejected: with one answer there is no such computer.
- **Support two protocol versions for a while.** Rejected, as in ADR-0062 and ADR-0090: it is a compat layer that only grows.
- **Negotiate each service.** Rejected: every client would have to design every combination.
- **Let the Host daemon update itself, as `ApplyRemoteUpdate` does between computers.** Rejected for a computer with the app: a daemon that is newer than its Desktop can lock the person out of the window in front of them.
- **Update the Host daemon silently.** Rejected for the same reason.

## Consequences

- Desktop up to the first release with this change cannot be asked. It has to be updated on the computer once more.
- A computer without the Sigo app, such as a Linux server, offers no button.
- Desktop shows another computer that needs an update as before; it does not ask it yet.
