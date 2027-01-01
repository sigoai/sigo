---
id: 0103
title: "My computers: remove offline computers with a confirm dialog; environment_taken names the account or the stale record"
group: Settings (decided 2026-12-10)
date: 2026-12-10
---

# 0103 My computers: remove offline computers with a confirm dialog; environment_taken names the account or the stale record

> 2026-12-10 (SIGO-553). Boards: `DeskDevices` (`removal` and `link` axes) and `WebEnvironments` (`removal` axis).

> Amended by [0272](./0272-the-browser-has-the-desktop-window.md) (2027-01-01): `My computers` goes, and the browser removes a computer on its own page in Settings.

## Background

A computer whose local `~/.sigo` was rebuilt never comes back online under its old identity, yet its record keeps a slot on the account. The API could already remove a link (`DELETE /v1/account/environments/:id` with an `If-Match` link generation), but only the computer itself could read that generation, so a lost computer could never be removed. When Desktop sign-in hit `environment_taken`, it said "already linked to another account" even when the same account held an old record of this computer under a different key.

## Decision

- **Who gets `Remove`.** Every offline row in My computers that is not `This computer` shows a secondary `Remove` capsule at the end of the row, the same weight as `Revoke` on device rows. Online rows and `This computer` never show it: those are signed out on the computer itself (`Sign out`, `sigo unlink`). The list carries each link's generation, and a row without one (an older Service) shows no `Remove`.
- **Confirm.** `Remove` opens an alert dialog stacked over Settings (Desktop) or the page (Web), the same pattern as token revoke ([0100](./0100-personal-access-tokens-settings-section.md)): "Remove <name>?" / "It leaves My computers and frees a slot. To add it back, sign in on that computer again." with `Cancel` and a `danger` `Remove computer`. The button shows its loading state while the request runs.
- **Failures stay in the dialog**, as an inline `danger` line above the buttons, and never remove anything: the list is stale (`link_changed`, the computer linked again since the list loaded) asks to close, check the list and try again; a disconnect the Relay has not confirmed (`unlink_pending`) asks to try again in a moment; anything else is the generic network error.
- **On Web**, an offline row is no longer a link and no longer fades as a whole: its icon and text fade to 60%, and `Remove` stays at full strength.
- **`environment_taken` copy.** The Service says why. When another account holds the computer and Host daemon knows the locally linked account name: "This computer is linked to <name>. Sign in as <name>, or remove it from that account's My computers, then sign in again." Without a name it says "another account". When this account still holds an old record of this computer under a different key: "Your account still has an old record of this computer. Remove it from My computers below, and this computer links again." In that case the stale row is not marked `This computer` and offers `Remove`. Removing it (or freeing a slot after `quota_reached`) links this computer again without signing in again.

## Rationale

- Removal is the only way to recover a slot from a computer that will never come back, so it belongs where the slots are counted.
- Restricting it to offline computers other than this one keeps a remote action from cutting off a computer someone is using; those are signed out on the computer itself.
- The generation in `If-Match` means a stale list can never remove a computer that has since linked again.

## Superseded old decisions

None. [0039](./0039-settings-dialog.md)'s no-nested-dialog rule is narrowed here the same way as in 0100.

## Corresponding check rules

Pending check: none yet; relies on design review and `tooling/tests/desktop-devices.spec.ts`.
