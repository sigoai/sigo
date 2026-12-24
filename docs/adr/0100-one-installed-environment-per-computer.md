---
status: accepted
---

# One Installed Environment per Computer in an Account

Date: 2026-12-24. Accepted by the owner on 2026-12-24, under the brief "ultimate user experience, no legacy constraints, no technical debt, large changes are fine, follow best practice". Amends [ADR-0014](./0014-one-environment-service-per-computer.md) and [ADR-0062](./0062-os-managed-host-daemon.md), which allow one Environment per state directory. Implemented, not released yet (SIGO-1299).

The Mobile Inbox filter showed the same Mac twice, under the same name. An Environment ID is created per state directory, and the default name is the hostname. The Mac in question had three state directories linked to one account: the installed daemon (`~/.sigo-host`), a directory left by an older release (`~/.sigo`), and a `pnpm dev` instance (`.scratch/dev/state`). The Service has no way to know that they share a computer, so every client lists them as separate computers and each takes a slot in the quota.

## Decision

### Identity

- **Every Environment link has an origin (P2).** It is exactly one of `installed { hostKey }`, `development { hostKey, label }`, or `cloud`. `cloud` is assigned by the Service and never accepted from a daemon.
- **The state directory decides the origin.** The default directory is `installed`: `.sigo-host` in the home that the account database of the OS names, whatever `$HOME` says, so that a test or development daemon with another `$HOME` cannot replace the daily one. Only a user without an entry there falls back to `$HOME`. Any other `SIGO_STATE_DIR` is `development`, labeled with `SIGO_COMPUTER_NAME` or, without it, the worktree or directory name. Callers cannot declare themselves `installed`.
- **The host key identifies a computer without revealing it.** It is `HMAC-SHA-256(platformId, "sigo-host-key.v1" || serviceOrigin || accountId || osUserId)` with length-prefixed fields. `platformId` is `IOPlatformUUID` on macOS and `/etc/machine-id` on Linux. The platform ID never leaves the computer, and two accounts or Services cannot match their host keys. Two OS users on one computer are two Environments. A computer without a readable platform ID, such as a minimal container, uses a random key stored in its state directory instead: linking works, but a reset creates a duplicate.
- **The host key is not a credential (P4).** It only finds duplicates. It grants no access, moves no device trust, and a replacement Environment has new keys that devices verify under the existing rules.
- **The Service enforces uniqueness.** Within an account, one link may exist per `installed` host key, and one per `development` host key and label.

### Replacing a link

- **Offline predecessor: replace without asking (P1).** When a signed-in user links an Environment whose key matches an offline link, the new link replaces the old one and uses its quota slot. A name chosen by the user carries over.
- **Online predecessor: ask.** The Service answers `409 computer_active` with the existing link's generation. Settings on the new computer says so and offers to replace the other one, which resends the request with that generation ([design decision 0185](../design/decisions/0185-one-row-per-computer.md)). Cloned virtual machines can share a platform ID, and this stops them from replacing each other in a loop.
- **Replacement reuses the unlink sequence.** A link spans D1 and the Relay object, so one transaction cannot cover both. The old generation is fenced and disconnected first, then one D1 batch removes it and inserts the new link. An interrupted replacement resumes against the same generation.
- **A replaced daemon stops.** If it connects again, the Relay answers `superseded`. It stops retrying, and Settings there offers to take the place back. Neither the daemon nor Desktop links it again without that press.

### Development instances

- Release builds leave `development` Environments out of Inbox, filters, Spaces, and pickers. Desktop and Web Settings list them under `Development`, where an offline one can be removed.
- Development builds of the clients show them everywhere, with their label.
- They count toward the quota.

### Names

- The daemon reports a default name: the macOS computer name, or the hostname without `.local`. A Development environment adds its worktree in parentheses, `main` for the primary checkout, and `SIGO_COMPUTER_NAME` replaces the whole name. A name set by the user is stored separately and always wins. Today both use one column, and linking again overwrites a rename.
- When two computers would show the same name, the Service adds a number to the later one (`MacBook Pro 2`). Clients never resolve name collisions.

### Clients

- Mobile gains `Remove` for offline computers, with the rules of [design decision 0103](../design/decisions/0103-remove-offline-computers.md).
- The Mobile computer filter and the offline cards in Inbox are not reworked here. [Design decision 0177](../design/decisions/0177-the-phone-follows-the-same-line.md) already replaces both with Home, where an offline computer is a gray row.

## Migration

Links and the link protocol are persisted contracts, so they migrate (P4). No client or daemon keeps a compatibility path afterward.

1. Add nullable origin columns and the unique indexes. The link proof moves to a new version that also signs the origin.
2. An upgraded daemon reports its origin in an environment-signed request when it connects. It holds no account credential, so it cannot link again by itself. If the report matches another link, an offline one is replaced; if the other is online, both stay and Settings asks the user to choose (`listedTwice`). The unique index applies only to the link that holds the key.
3. 30 days after the release, links without an origin are removed and the column becomes required. Those computers must update and sign in again. Settings shows the date on affected computers beforehand.

## Considered options

- **Merge by name in the clients.** Rejected: two computers can share a name, three clients would repeat the rule, and duplicates would still use the quota.
- **Copy the Environment identity to the Keychain so that it survives a reset.** Rejected: the identity would have two owners, and a deliberate reset would no longer create a new trust boundary.
- **Send the platform ID or a plain hash of it.** Rejected: it would be a stable hardware identifier that links accounts.
- **Always replace, even when the old link is online.** Rejected: cloned machines would disconnect each other forever.
- **Refuse to link a computer without a platform ID.** Rejected: a possible duplicate after a reset is better than not working at all.
- **Only name development instances differently.** Rejected as the whole fix: reinstalling or resetting state would still create duplicates.

## Consequences

- A reset or reinstall keeps one row, but devices must be trusted again.
- Replacing the main board of a Mac, or regenerating `/etc/machine-id`, creates a new computer. The old row is removed by hand.
- Someone who runs a second long-lived daemon with a custom `SIGO_STATE_DIR` on the same Service will find it under `Development`.
- A phone with the release app no longer sees a `pnpm dev` instance in Inbox. Testing one needs a development build.

## Evidence required

Tests on the real Service and Relay code cover: reinstall with the old link offline; a clone with the old link online; an interrupted replacement; a replaced daemon reconnecting; two OS users; two computers with one name; a rename followed by linking again; and an upgrade that reports an origin already in use.
