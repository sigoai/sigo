---
status: accepted
---

# Machine Targets Inherit Host Environment Authorization Without Separate Approval

SIGO-195 brings Projects and terminals from `hc machine` targets into the same workbench. Remote cores do not run Sigo's Access service—`hc machine` routing, authentication, and remote execution are handled by the local core, making the machine target simply a link held by the local core. Any connected Sigo client is either the local owner or a device already trusted under the host environment's `AccessPolicy`, and every layout read/write or terminal operation on a machine target passes through the host Companion's `WorkbenchAccess` checks.

## Decision

- **Host environment is the authorization authority**: layout reads/writes, terminal observation, and taking control on a machine target inherit the host environment's `WorkbenchAccess` (local owner or trusted device). Device approval, revocation, and the **New-device approval** toggle belong strictly to the host computer.
- **No separate approval on the target machine**: the remote core stores no Sigo device public keys and never prompts for its own verification code. Linking a machine via `hc machine` on the local core delegates that link to the host environment; revoking a device on the host computer immediately revokes its access to all machine targets as well.
- **Control actions follow `mayControl`**: creating terminals, ending terminals, and splitting panes on a machine target pass through `mayControl` against the host's device session just like local targets.
- **Failures are scoped to target status**: disconnects, re-authentication prompts, or core unavailability on a machine target affect only that target and recover cleanly once it reconnects.

## Considered options

- **Require installing Companion on every machine target and approving devices separately**: adds redundant friction over an already-authorized `hc machine` link and is impossible on 0.1.x remote cores without Access. Rejected.
- **Proxy machine targets as observe-only, forbidding create/end**: undermines seamless multi-machine continuation from one workbench when `mayControl` already gates permissions. Rejected.
- **Store machine-target device trust in the cloud account**: violates the two-trust-boundary rule ("`AccountSession` is never an `AccessSession`", [ADR-0002](./0002-accounts-and-relay-replace-invites.md)) and cannot enforce revocation locally. Rejected.

## Consequences

- Security of a machine target depends on the host environment's device trust and local `hc machine` configuration; administrators of the remote machine remain responsible for protecting its core socket and OS user.
- Other local users on the remote machine are outside Sigo's device list, consistent with the local core model.
- Introducing per-target approval in the future would require adding Access support to remote cores under a separate proposal (SIGO-195 review C6).
