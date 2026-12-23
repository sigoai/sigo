---
id: 0105
title: "Workspace membership: top-bar share popover, Members page, invitation preview, Access requests, and Inbox items"
group: Workspaces (decided 2026-12-10)
date: 2026-12-10
---

# 0105 Workspace membership: top-bar share popover, Members page, invitation preview, Access requests, and Inbox items

> 2026-12-10: the screens for [ADR-0052](../../adr/0052-workspace-membership-invitations-and-join-quota.md). This decision supersedes the Members page bullets of [0074](./0074-workspace-settings-dialog.md). Boards: `DeskWorkspaceShare`, `DeskWorkspaceMembers` (redrawn), `WebWorkspaceJoin`, `DeskWorkspaceNoAccess`, `DeskInboxWorkspaceItems`, `IOSWorkspaceJoin`, plus copy updates in `DeskWorkspaceGeneral`, `DeskWorkspaceTransfer`, `LimitNotice`, `DeskDowngrade`, and `DeskPlans`.

> 2026-12-23 (SIGO-1200): Desktop no longer opens the invitation preview through a deep link. `WebWorkspaceJoin` is a browser-only page, and invitations always use the Web URL. The join token is a bearer credential, so it stays out of generic deep-link records. See [Intentionally Dropped](../../desktop-nsh-parity.md#intentionally-dropped).

## Background

ADR-0052 adds three roles (`Owner`, `Member`, `Guest`), email invitations, an Invite link, Access requests, `Members can invite`, and a per-person join quota: a Free account owns 1 Workspace and joins 1 other Workspace as a Member, and Guests are never limited. The 0074 Members page still showed multiple Owners and invitations by username. It also had no everyday sharing entry outside Settings.

## Decision

The model is Figma and Linear: sharing happens where you are, and Settings is for managing. Every list updates optimistically, and undo replaces confirmation wherever the action is reversible.

### Share popover (`DeskWorkspaceShare`)

- **Entry.** The Workspace top bar's right side has an avatar stack of up to 4 avatars plus `+N`, then an `Invite` button ([0076](./0076-workspace-top-bar-tasks-documents-designs.md)).
  - The Owner sees `Invite` always. A Member sees it when `Members can invite` is on. A Guest never sees it.
  - Clicking the avatar stack opens the same popover.
- **Popover.** It is 440px wide, anchored under the button, with the title `Invite to <Workspace>`.
- **Invite row.** The row holds an email chip field, a role select (`Member`, `Guest`; default `Member`), and a primary `Invite` button. The button is disabled until there is at least one valid chip.
  - Typing suggests people you share other Workspaces with, showing avatar, name, and email.
  - Pasting text containing commas, spaces, or newlines splits it into chips.
  - Chips show a state:
    - a malformed email shows a `danger` outline;
    - someone already here is muted, with the note `Already in <Workspace>`;
    - someone at their join quota for a Member invite shows a `status-attention` dot, with the inline note `<name or email> needs to upgrade to join as a Member` and a text action `Invite as Guest instead`.
  - Over-quota chips still send.
- **Disclosure line.** A single muted line under the row reads `People you invite can see every Task, Document, Design, and published evidence here, including what already exists.`
- **Requests.** When Access requests are pending, a `Requests` group sits first. Each row shows avatar, name, email, and time. Each row has a role select and `Approve` / `Decline` buttons. Approving does not ask for confirmation, and approved rows move into the people list.
- **People with access.** The list shows Owner first, then you, then everyone else by name. Each row has an avatar, name (with a `You` tag on yours), and email (visible to the Owner only).
  - The Owner gets a role select on each row (`Member`, `Guest`, then a separator, then `Remove…`).
  - Others see the role as text.
  - Pending invitations are listed in the same list, with a dashed avatar and `Invited · expires in 6 days`. The row menu holds `Resend` and `Revoke`, and Revoke shows an `Undo` toast.
  - After 6 rows the list collapses to `Show all N`.
- **Invite link footer** (Owner only).
  - Off: a link glyph, `Invite link`, the hint `Off`, and a switch.
  - On: `Anyone with the link joins as a Member`, with the role as an inline select, a `Copy link` button that turns into `Copied` for 2 seconds, and an overflow menu holding `Expires: Never / 1 day / 7 days / 30 days` and `Reset link…`.
  - Reset confirms with `The current link stops working right away.`
- **Footer link.** `Manage members` opens `Workspace settings › Members`.
- **After `Invite`.** Chips turn into pending rows at once, and a toast reads `Invited 3 people`. A failed email shows a row error with `Retry`.

### Members page (`DeskWorkspaceMembers`, redrawn)

- **Header.** A filter field, a segmented control (`All`, `Members`, `Guests`, `Pending`, each with a count), and `Invite people`. `Invite people` opens the share popover's invite row as a dialog.
- **Rows.** Each row shows avatar, name, `You`, email (Owner only), `N Bots here`, the role, and `Joined Dec 3 · via invite link` (also `via invitation`, `via request`, `created the Workspace`).
  - The Owner has a role select per row and a row menu with `Make Owner…` and `Remove from Workspace…`. `Make Owner…` opens the `DeskWorkspaceTransfer` send state and is shown for Members only.
  - The Owner's own row reads `Owner` with no controls.
- **Changing a role.**
  - Member to Guest confirms in a small popover: `<name> will no longer edit, and their 2 Bots leave this Workspace.`
  - Guest to Member checks the join quota. Over the quota, the option is disabled with `<name> needs to upgrade to become a Member`.
- **Pending filter.** It shows invitations (invitee, inviter, role, expiry in `status-attention` under 24 hours, `Resend`, `Revoke`) and Access requests (`Approve` / `Decline`).
- **`Invitations` group** (Owner only):
  - the `Members can invite` switch, with the hint `Members can invite people and approve requests`;
  - the Invite link row, the same as in the popover.
- **`Your Bots on this Workspace`.** Unchanged from 0074.
- **`Membership history`** (Owner only). The last 20 events, collapsed by default, for example `Mei joined via invite link · Dec 3` and `Ken was removed by Leen · Dec 5`.
- **Remove dialog.** Titled `Remove Ken from Payments?`, it lists only the consequences that apply:
  - loses access right away;
  - past comments stay, marked `Former member`;
  - `2 Bots leave and 1 in-progress attempt stops`;
  - `1 review request is canceled`;
  - `2 pending invitations Ken sent are revoked`.

  Then `Ken's 4 open Tasks` with a select: `Leave without owner` (default) or a member. Buttons: `Cancel` and a danger `Remove`.

- **Member and Guest view.** Read-only, with no emails. The footnote reads `Only Leen, the Owner, can change roles or remove people.`

### Invitation and Invite link preview (`WebWorkspaceJoin`)

- **Layout.** A centered card like `WebDesktopConnected` ([0104](./0104-desktop-sign-in-browser-flow-and-connected-page.md)), showing:
  - the Workspace tile and name;
  - `Leen invited you to join Payments as a Member`, or `You're invited to join Payments` for an Invite link;
  - an avatar stack with `Mei, Ken, and 3 others are here`;
  - the disclosure line;
  - a primary `Join Payments` button and a text `Decline` button.
- **States:**
  - `signedOut`: provider buttons titled `Sign in to join`, and `Invitation for mei@example.com`.
  - `ready`: as described above.
  - `otherAccount`: `This invitation was sent to mei@example.com. You're signed in as mei.w@gmail.com.` with `Join as mei.w@gmail.com` and `Use another account`. Allowed because the secret link proves the mailbox.
  - `upgrade`: `You're already a member of Design Crit. On Free, you can join one other Workspace as a Member.` with a primary `Upgrade to join` and `Not now`. Upgrading returns here and joins in one click.
  - `expired`: `This invitation expired` with `Ask Leen for a new one.` and `Request access`.
  - `revoked`: `This invitation is no longer valid` with `Request access`.
  - `linkOff`: `This invite link no longer works` with `Request access`.
  - `alreadyMember`: `You're already in Payments` with `Open Payments`.
  - `joined`: a brief success state, then the Workspace opens with the toast `Welcome to Payments`.
- `Decline` notifies no one. The invitation simply stops appearing.

### No access and Access request (`DeskWorkspaceNoAccess`)

A non-member who opens a link to a Task, Document, or Design sees an empty-state card in the Workspace main area. The card names neither the Workspace nor the item.

- `request`: a lock glyph, `You need access`, the hint `Ask to join the Workspace this belongs to. Your request goes to the people who can invite.`, an optional message field, a `Request access` button, and `Signed in as <email> · Switch account`.
- `pending`: `Request sent`, `You'll get access as soon as someone approves it.`, and `Withdraw request`.
- `removed`: when membership ends while open, the current view becomes `You no longer have access to Payments` with `Go to Inbox`. The card does not say whether the person was removed or the Workspace was deleted.

### Inbox items (`DeskInboxWorkspaceItems`, `IOSInbox` additions)

Rows sit under `Needs you`. Each shows a Workspace tile and resolves itself everywhere when acted on:

- invitation: `Leen invited you to Payments` with inline `Join` and `Decline`. If the person is over the join quota, `Join` becomes `Upgrade to join`.
- Access request: `Mei asked to join Payments` with a role select and `Approve` / `Decline`.
- ownership transfer: `Leen wants you to own Payments`, which opens the `DeskWorkspaceTransfer` receive state.

Informational events show in the `Done` group as single lines that clear when read, for example `Mei joined Payments`, `Ken declined your request`, and `You were removed from Payments`.

### iOS (`IOSWorkspaceJoin`)

A sheet opened from push, a universal link, or Inbox. Its states are `ready`, `otherAccount`, `upgrade`, `expired`, and `removed`. Upgrade uses StoreKit ([ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md)).

### Copy updates elsewhere

- `DeskWorkspaceGeneral`: the Owner's `Leave Workspace…` becomes a `Transfer ownership…` button with the hint `To leave, make someone else the Owner first.`
- `DeskWorkspaceTransfer`: Guests are disabled in the recipient list with `Guests can't become the Owner`. The fit line uses Workspaces owned.
- `LimitNotice`:
  - drop the `members` kind;
  - change the `guests` kind to `Guests can view, comment, and review, but can't edit. Inviting guests is free on every plan.`;
  - add a `join` kind: `On Free, you can join one other Workspace as a Member. Upgrade to join more. Joining as a Guest is always free.`;
  - set the `spaces` kind to Free = 1 Workspace.
- `DeskDowngrade`:
  - drop "new invites wait" and "guests lose access";
  - owned Workspaces beyond 1 become read-only for every member;
  - add `Workspaces you joined`: choose the one that stays active; the rest become read-only for you only.
- `PlanBanner`:
  - `frozenMember` (an owned Workspace frozen by its Owner's plan) reads `<Workspace> is read-only. Ask <Owner>, who owns it.` and names no plan;
  - a new `frozenJoin` reads `<Workspace> is read-only for you. On Free, you can be a Member of one other Workspace.` with `Upgrade` and `Choose Workspace`.
- `DeskPlans`: replace the `Members per Workspace` and `Guests` rows with `Workspaces you own: 1 / Unlimited / Unlimited` and `Workspaces you join as a Member: 1 / Unlimited / Unlimited`, with the footnote `Every Workspace has unlimited members. Guests are free on every plan.`

## Rationale

- Figma, Linear, Notion, and Google Docs all share from the object itself. A popover keeps inviting to a few seconds without losing context.
- Showing the join quota while typing, with a Guest alternative, prevents the worst moment: an invitee who discovers a paywall after the inviter has already moved on.
- Deriving Inbox actions from pending rows lets one action resolve the item on every device.
- The no-access card hides the Workspace and item names so that a leaked link reveals nothing.
