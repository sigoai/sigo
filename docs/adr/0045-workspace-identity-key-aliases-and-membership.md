---
status: accepted
---

# Workspace Identity, Key Aliases, and Membership

> **Revised 2026-12-10 by [ADR-0052](./0052-workspace-membership-invitations-and-join-quota.md).** Roles are `owner`, `member`, and `guest`. Deleting an Owner's Account first requires transferring or deleting each owned Workspace that has other members.

Date: 2026-12-09. A Workspace is identified by a UUIDv7 id, and a Task will be identified by `(workspace_id, number)`; the Workspace key is display only. Changing the key updates one row and records the former key in `workspace_key_aliases`, so old Task numbers and links keep resolving without renumbering Tasks. A Workspace key is unique per Owner across live, deleted-but-restorable, and alias keys, so references never become ambiguous within one Owner's Workspaces, while two Owners may both use `PAY`. Every member, including the Owner, is a row in `workspace_memberships` with a `role`; a partial unique index on `(workspace_id) WHERE role = 'owner'` enforces exactly one Owner ([ADR-0036](./0036-personal-workspace-entitlement-and-service-split.md)), and ownership transfer becomes a two-row update in one transaction.

## Consequences

- A global unique key was rejected because short keys would be squatted; a non-unique key was rejected because `PAY-41` would be ambiguous inside one Owner's Workspaces.
- Deleting a Workspace sets `deleted_at` and keeps its key and aliases reserved until the daily purge removes the Workspace 7 days later. Before an Owner can delete their Account, every live owned Workspace that has other active members must first be transferred (with the recipient's acceptance) or deleted; account deletion is rejected with the list of unresolved Workspaces until none remain ([ADR-0052](./0052-workspace-membership-invitations-and-join-quota.md)). Once resolved, deleting the Owner's Account immediately purges remaining owned Workspaces (solo live Workspaces and any already-deleted Workspaces) and removes the Account's memberships in other Workspaces.
- Every write carries the expected `version` and fails with `VERSION_CONFLICT` on mismatch.
- Writes pass through a `WorkspaceEntitlement` port; the official Service uses an always-allow implementation until subscriptions exist, and self-hosting always allows.
