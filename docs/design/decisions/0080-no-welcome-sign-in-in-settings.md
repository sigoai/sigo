---
id: 0080
title: "No welcome page; sign-in lives in Settings"
group: Connection and account (decided 2026-12-06)
date: 2026-12-06
---

# 0080 No welcome page; sign-in lives in Settings

> Partly superseded by [0169](./0169-one-main-line-and-home.md) (2026-12-22, desktop): with no terminals the first page is Home. A missing core is still explained in the work area.

> Revised by [0167](./0167-settings-window-on-s2.md) (2026-12-22): the account sits at the bottom of the Settings sidebar and opens Account. It is still the only place to sign in.

> Updated 2026-12-24 by [0186](./0186-an-empty-sidebar-has-one-way-on.md): signed out, the `+` of `Bots` leads to signing in, in place of the row.

> Updated 2027-01-02 by [ADR-0137](../../adr/0137-sigo-sets-up-the-default-core.md): Sigo installs and starts a missing core by itself. The work area shows `Setting up terminals…`, and asks for something only when that fails. Not built yet.

> 2026-12-06, decided by the owner: the first launch opens the terminal workbench like herdr-app, and the account is entered from Settings like a launcher's settings window.

## Background

The Desktop first-launch page (`DeskCoreMissing`) did two jobs in one blocking card: confirm the local core, then offer GitHub and Google sign-in with a `Not now` escape. Local use already works without an account ([0007](./0007-desktop-local-without-login.md)), so the page asked a question most first launches did not need answered, and it was a second sign-in surface next to Settings. [0069](./0069-workspaces-entry-in-sidebar-footer.md) had already put the account card at the top of Settings but only drew the signed-in state.

## Decision

- **No welcome page.** The first launch opens the workbench exactly like every later launch. There is no one-time page and no `Enter workbench` step. `DeskCoreMissing` is removed.
- **Missing core is explained in the work area.** If no core is found, the work area shows `herdr-core not found` with `Find again` and `Choose core in Settings`. The sidebar, Settings and account entries stay usable. Changing the core stays in `Settings > General`. Board: `DeskStateEmptyWork` (`kind=noCore`).
- **A core with no terminals shows an empty work area**: `No terminals yet` and `New terminal`. Nothing is created automatically. Board: `DeskStateEmptyWork` (`kind=noTerminals`).
- **Sign-in has one entry: Settings.** Signed out, the account card at the top of the Settings nav is a placeholder avatar with `Not Signed In` and no plan tag. It opens Account and devices, which shows a Raycast-style page: placeholder avatar, `Not Signed In`, and one `Get started` row with a single `Sign in` button. The provider (GitHub or Google) is chosen on the login page in the system browser, not with buttons in the app. Computers and devices are not drawn until there is an account.
- **Phases on that page** (`DeskDevices` axis `account`): `signedOut`; `signingIn` (`Finish signing in in your browser`, `Cancel`, `Open browser again`); `failed` (inline error, `Try again`); `cliLinked` (this computer was already linked with `sigo login`, Desktop is not signed in; the row names the account). Errors are inline, never a dialog.
- **Self-hosted server** sits under the sign-in row: `Server · Official` and `Use self-hosted server`, which expands an address field inside the page (no dialog on a dialog, [0039](./0039-settings-dialog.md)).
- **After signing in**, the dialog stays on the Account page and shows the signed-in view. It does not resume the action that led there and does not close.
- **Signed-out workbench**: the Bots section stays visible with no Bots and one `Sign in to create Bots` row; its `+` button does the same. `Add phone` and the footer account button also open the Account page. Nothing else changes, and there are no banners, badges or demos ([0061](./0061-mobile-space-detail-look-no-demo.md)). The Workspaces footer entry appears only when signed in, as in 0069.

## Rationale

Local terminals are the product's first screen; an account only adds cross-device use. Putting every account action behind one Settings page removes the duplicate sign-in surface and keeps a single place to learn the account state.

## Consequences

- `DeskShell` `bots=off` becomes `bots=signedOut`: the Bots section is now always drawn, and the footer shows the account button until signed in. New prop `workEmpty` draws the empty work area.
- `DeskSettingsNav` gains `signedIn`. `DeskDevices` gains `account` and `selfHost`.
- Implementation: SIGO-402 (parent), SIGO-403 (signed-out Account page), SIGO-404 (remove the welcome page), SIGO-405 (self-hosted server switch in Desktop).

## Superseded decisions

The first-launch welcome page and its `Not now, use on this computer only` escape. [0007](./0007-desktop-local-without-login.md) stands.
