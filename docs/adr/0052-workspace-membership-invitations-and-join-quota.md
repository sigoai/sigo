---
status: accepted
---

# Workspace Membership: Guests, Email Invitations, Invite Links, and a Join Quota Instead of Member Limits

> **Revised 2026-12-30 by [ADR-0127](./0127-workspaces-are-billed-and-personal-features-are-free.md).** The quotas on owning and joining Workspaces are gone, and a transfer no longer checks the recipient's plan. Upgrading turns off `Members can invite` for the `Member` role. [ADR-0128](./0128-lark-verification-guards-a-workspace.md) adds Lark verification for Members.

> [ADR-0075](./0075-explainers.md) allows sharing a single Explainer with a Workspace. Tasks, Documents, and Designs still have no per-item sharing.

Date: 2026-12-10. Decided by the owner.

Sigo is a consumer product, not team SaaS. Sigo charges people, never Workspaces: each person's own plan decides how many Workspaces they may own and join. We therefore drop per-Workspace member limits, limit Free accounts to owning one Workspace and joining one, add a `Guest` role that is never limited, and replace "invite a named account" with email invitations, an optional Invite link, and Access requests.

## Decision

### Roles and permissions

- Workspace roles are `Owner`, `Member`, and `Guest`. There is no `Admin`. Exactly one Owner ([ADR-0045](./0045-workspace-identity-key-aliases-and-membership.md)).
- Only the Owner removes people, changes roles, manages the Invite link, transfers ownership, and deletes the Workspace.
- Members create, edit, delegate, comment, and review. When `Members can invite` (a per-Workspace switch, on by default) is on, Members also send invitations, approve Access requests, and revoke invitations they sent.
- Guests see the whole Workspace, comment, and decide on review requests naming them. They never create or edit Tasks, Documents, or Designs, never delegate, and never add Bots. There is no per-item sharing: authorization stays "is an active member of this Workspace, with this role".

### Plan rules (revises [ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md))

- A Workspace has no member or guest limit on any plan. An operational abuse cap (default 200 people per Workspace, 50 invitations per account per day) is a setting, not a plan feature.
- A Free account owns at most 1 Workspace. Deleted Workspaces do not count, but restoring one checks the quota.
- A Free account joins at most 1 other Workspace as a `Member`, whatever the Owner's plan. Owning and joining are separate quotas: an account that owns no Workspace still joins only one. Guest memberships never count. Pro and Max own and join without limit.
- The quota counts current memberships, so leaving a Workspace frees its slot. The product only promotes upgrading.
- At the limit, the invitation still sends. The inviter sees "They'll need to upgrade to join". The invitee's preview offers `Upgrade to join`. The inviter's plan never changes the outcome.
- After a downgrade, nobody is removed and the person chooses what stays active. A Workspace they own beyond the quota becomes read-only for every member, as in ADR-0046, and members are told to ask the Owner without seeing the plan. A Workspace they joined beyond the quota becomes read-only for them only. An Owner's downgrade never changes other members' join quotas.
- Gifting plans to other people is out of scope. Apple In-App Purchase cannot gift auto-renewing subscriptions. Paying Owners bring in outside collaborators as Guests.
- The quota is checked through the `WorkspaceEntitlement` port (`canOwnWorkspace`, `canJoin`). The official Service keeps an always-allow implementation until billing ships. The counting queries and the `JOIN_LIMIT_REACHED` client states ship now.

### Joining

- **Invitation**: addressed to an email (normalized lowercase) with a role. It is single-use, revocable, and expires in 7 days (derived from `expires_at`, with no sweeper job). It can be accepted by either of these:
  - a signed-in account whose verified email matches; the invitation also appears in that person's `Inbox`;
  - anyone signed in who opens the emailed secret link. Opening the link proves possession of the mailbox and covers Apple private-relay and placeholder emails.
- Tokens are 32 random bytes and are stored only as SHA-256.
- **Invite link**: at most one per Workspace. It is off by default and carries a role and an optional expiry. Resetting it rotates the token.
- **Access request**: a non-member opening a link to Workspace content can request access. It goes to everyone who may invite. A requester can have one pending request per Workspace, and may request at most once per Workspace per 24 hours.
- **Explicit join**: every path ends in a preview with the Workspace name, Owner, member avatars, and the disclosure. `Join` is explicit. Every path converges on one domain operation, `admitMember`, which owns the quota check, the idempotency, and the membership event.

### Leaving and removal

- Removing or leaving deletes the membership row. `Former member` is derived from the missing row and needs no stored state.
- In the same transaction:
  - review requests naming the person are canceled;
  - invitations they sent are revoked;
  - their Bots leave, and in-progress attempts stop;
  - their open Tasks become ownerless, or move to a member the Owner picks in the remove dialog.
- The Owner cannot leave. They transfer ownership or delete the Workspace.
- Deleting an Owner's Account first requires transferring or deleting each owned Workspace that has other members. Solo Workspaces are purged as before. This revises ADR-0045.

### Ownership transfer

ADR-0046's lifecycle applies:

- a single pending transfer per Workspace;
- only Members (not Guests) can receive it;
- the recipient's plan must fit;
- on acceptance, one transaction swaps the two membership rows and `workspaces.owner_account_id`, and the previous Owner stays a Member.

### Storage (D1, `contexts/workspaces`)

- `workspace_memberships`:
  - holds active rows only;
  - `role` has a CHECK constraint (`owner`, `member`, `guest`);
  - adds `invited_by` and `via` (`created`, `invitation`, `link`, `request`, `transfer`).
- `workspaces` adds `members_can_invite`.
- New tables:
  - `workspace_invitations`, with a partial unique `(workspace_id, email) WHERE status = 'pending'`;
  - `workspace_invite_links`, keyed by `workspace_id`;
  - `workspace_access_requests`, with a partial unique pending `(workspace_id, account_id)`;
  - `workspace_ownership_transfers`, with a partial unique pending `(workspace_id)`;
  - `workspace_member_events`: append-only membership history, shown to the Owner.
- Membership operations are idempotent guarded statements and do not bump the Workspace `version`.

### API

Contract-first oRPC procedures in the `workspaces` contract ([ADR-0044](./0044-contract-first-orpc-for-workspace-apis.md)):

| Group           | Procedures                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Members         | `members.list`, `members.setRole`, `members.remove` (with optional `reassignTasksTo`), `leave`                                                                                                                           |
| Invitations     | `invitations.create` (many emails, one result per email), `invitations.list`, `invitations.revoke`, `invitations.resend`, `invitations.preview` (by token, without sign-in), `invitations.accept`, `invitations.decline` |
| Invite link     | `inviteLink.get`, `inviteLink.set`, `inviteLink.reset`, `inviteLink.preview`, `inviteLink.join`                                                                                                                          |
| Access requests | `accessRequests.create`, `accessRequests.list`, `accessRequests.approve`, `accessRequests.decline`                                                                                                                       |
| Transfer        | `transfer.create`, `transfer.cancel`, `transfer.accept`, `transfer.decline`                                                                                                                                              |

Non-members still get `NOT_FOUND` everywhere except the token previews.

### Notifications

- Actionable items (invitations to me, Access requests I can approve, transfers to me) are derived from their pending rows when `Inbox` loads. They resolve everywhere the moment the underlying row does.
- Informational events (accepted, declined, removed) go to a new account-scoped `account_notifications` table with read state.
- Email is sent through Cloudflare Email Service via the Worker binding, behind an `EmailSender` port in `contexts/notifications`. A Resend or SMTP adapter, or a no-op for self-hosting, can replace it. Templates use React Email.
- Mobile push for invitations and transfers reuses the existing push gateway.
- There are no Durable Objects. Clients refetch on focus and poll `Inbox` every 60 seconds. A removed member's next request gets `NOT_FOUND`, and the client shows a "You no longer have access" state.

### Surfaces

- Web and Desktop:
  - a top-bar `Invite` button opens a share popover, the everyday path: email chips with role, a compact member list, the Invite link toggle, and pending Access requests;
  - `Workspace settings › Members` is the full management page.
- Mobile ships only:
  - opening, accepting, and declining invitations;
  - the `Inbox` items;
  - the no-access state.

## Considered Options

- **Per-Workspace member limits (ADR-0046: 3 / 10 / unlimited).** Rejected. Members cost Sigo almost nothing, limits tax growth, and they need pending-seat accounting, frozen invitations, and fit checks.
- **Exempt Workspaces whose Owner pays from the join quota.** Rejected. It would make Sigo bill by Workspace, and an Owner's downgrade would push every member's quota over the limit at once. Under a per-person quota, a person's own plan alone decides their access, and paying Owners use Guests for outside collaborators.
- **Admin role.** Rejected for now. `Members can invite` removes the Owner bottleneck without a second management tier.
- **Per-item guest sharing (Notion-style).** Rejected. Item ACLs would touch every read path, search, `Inbox`, and Bot reads.
- **Invite only existing accounts, or by username.** Rejected. Accounts have no handle, and inviting someone who has not signed up is the main growth path.
- **A notification row for every actionable item.** Rejected. Copies drift from their source when someone resolves the item on another device.

## Consequences

- ADR-0046 loses its `Members per Workspace` and `Guests` rows and the Members freeze rule, and gains the Free limits of 1 Workspace owned and 1 Workspace joined as a Member.
- Design boards to redraw or add:
  - redraw `DeskWorkspaceMembers`, `LimitNotice`, and `DeskDowngrade`;
  - add the share popover, the invitation preview (signed out, matching, mismatched, expired, revoked, already a member, join limit), the Access request screen, and the `Inbox` rows.
- A Sigo-owned sending domain must be onboarded in Cloudflare with SPF, DKIM, and DMARC, and registered with Apple's private relay service.
