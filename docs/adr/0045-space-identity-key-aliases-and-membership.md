---
status: accepted
---

# Space Identity, Key Aliases, and Membership

> **Revised 2026-12-10 by [ADR-0052](./0052-space-membership-invitations-and-join-quota.md).** Roles are `owner`, `member`, and `guest`. Deleting an Owner's Account first requires transferring or deleting each owned Space that has other members.

Date: 2026-12-09. A Space is identified by a UUIDv7 id, and a Task will be identified by `(space_id, number)`; the Space key is display only. Changing the key updates one row and records the former key in `space_key_aliases`, so old Task numbers and links keep resolving without renumbering Tasks. A Space key is unique per Owner across live, deleted-but-restorable, and alias keys, so references never become ambiguous within one Owner's Spaces, while two Owners may both use `PAY`. Every member, including the Owner, is a row in `space_memberships` with a `role`; a partial unique index on `(space_id) WHERE role = 'owner'` enforces exactly one Owner ([ADR-0036](./0036-personal-space-entitlement-and-service-split.md)), and ownership transfer becomes a two-row update in one transaction.

## Consequences

- A global unique key was rejected because short keys would be squatted; a non-unique key was rejected because `PAY-41` would be ambiguous inside one Owner's Spaces.
- Deleting a Space sets `deleted_at` and keeps its key and aliases reserved until the daily purge removes the Space 7 days later. Deleting the Owner's Account purges owned Spaces immediately.
- Every write carries the expected `version` and fails with `VERSION_CONFLICT` on mismatch.
- Writes pass through a `SpaceEntitlement` port; the official Service uses an always-allow implementation until subscriptions exist, and self-hosting always allows.
