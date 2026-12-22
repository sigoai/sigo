---
id: 0100
title: "Personal access tokens: its own Settings section on Desktop and Web, small dialogs for create, show-once and revoke, none on mobile"
group: Settings (decided 2026-12-09)
date: 2026-12-09
---

# 0100 Personal access tokens: its own Settings section on Desktop and Web, small dialogs for create, show-once and revoke, none on mobile

> Revised by [0167](./0167-settings-window-on-s2.md) (2026-12-22): Personal access tokens is a page inside Account.

> 2026-12-09 (SIGO-534): UI for [ADR-0050](../../adr/0050-personal-access-tokens-for-cli-and-automation.md). Board: `DeskAccessTokens` (`view` axis: empty, list, create, noExpiry, created, revoke, limit; `platform` desktop / web).

## Background

ADR-0050 adds the Personal access token: an account credential for scripts, CI, the `sigo` CLI and agents. People create, list and revoke tokens in Settings. "Account and devices" ([DeskDevices](../DeskDevices.dc.html)) already holds sign-in, computers, devices and new-device approval, all of which are about who and what can reach a computer.

## Decision

- **Own section.** `Personal access tokens` is a Settings section of its own, listed after `Models` in DeskSettingsNav, not a group inside "Account and devices". A token is not a device and never changes device trust (ADR-0050), so putting tokens next to devices would suggest revoking one affects the other. The item is hidden when signed out, because tokens need an account and the only sign-in entry stays on "Account and devices" ([0080](./0080-no-welcome-sign-in-in-settings.md)). It is also hidden in Desktop agent mode (`pnpm dev:desktop --agent`), whose session is itself a token and cannot manage tokens.
- **Desktop and Web only.** The same web code serves both (`platform` axis only changes the nav and shell). Mobile has no management entry in v1: phones don't run the CLI or CI, copying a 45-character secret on a phone is error-prone, and ADR-0050 keeps mobile out of scope. IOSSettings gets no row for it.
- **Page.** An intro says what a token is for and what it can't do. Empty state: one centered card with `Create token`, then a `How to use a token` section with `sigo computer link --token`, `SIGO_TOKEN` and `Authorization: Bearer` snippets laid out flat on the page (no group fill: it is reference content, not settings, and the snippets stay the only filled surface). List: a `Tokens` header with the active count ("4 of 50 active") and `Create token`, then one inset grouped row per token: name, masked prefix (`sigo_pat_` + 4 characters + `…`), created date, `Last used …` or `Never used`, and an expiry column (`Expires <date>`, `No expiry`, or `Expired` tag with the date). A token expiring within 7 days says `Expires in N days` in `status-attention` with a clock icon, the same treatment as expiring invitations in Workspace settings ([0074](./0074-workspace-settings-dialog.md)). Expired rows keep the name muted and offer `Delete` instead of `Revoke`, since the token already stopped working; both call the same revoke endpoint.
- **Dialogs stacked inside Settings.** Create, show-once and revoke are small dialogs over the Settings dialog with their own `fill-scrim`, the same pattern Workspace settings uses for invite and delete ([0074](./0074-workspace-settings-dialog.md)). This is a deliberate exception to [0039](./0039-settings-dialog.md)'s "no dialog opens another dialog": the token must be shown once in a focused moment that the person dismisses on purpose, and revoke needs a confirmation that can't be scrolled past.
- **Create.** `Name` (1-64 characters, required) and `Expiration` as a five-option segmented control (`7 days`, `30 days`, `90 days` selected by default, `1 year`, `No expiry`) with the resulting date under it. A neutral note always says "Tokens grant full access to your account. Treat them like passwords." Choosing `No expiry` replaces the date line with a `status-attention-dim` warning that the token works until revoked. At 50 active tokens the create request fails and the dialog keeps the input and shows an inline `danger` error telling the person to revoke one first.
- **Show once.** Title "Copy your new token", the token in a well with a primary `Copy` button, then copyable `sigo login --token …` and `SIGO_TOKEN=…` snippets, and the sentence "You won't be able to see it again." `Done` closes it; afterwards only the masked prefix is shown.
- **Revoke.** Alert dialog "Revoke <name>?" / "Scripts and apps using this token stop working immediately. This can't be undone." with `Cancel` and a `danger` `Revoke token`.
- **Copy.** UI copy says `Personal access token` or `token`; never "PAT", "API key" or "Access token" ([ADR-0029](../../adr/0029-english-only-product-and-terminology.md), GLOSSARY).

## Rationale

- Keeping tokens out of "Account and devices" keeps the two trust models apart in the UI as they are in the domain: account credentials vs device trust.
- Stacked dialogs match the established Workspace settings pattern and give the one-time secret a single, explicit exit.

## Superseded old decisions

None. 0039's no-nested-dialog rule is narrowed for this section in the same way 0074 already does for Workspace settings.

## Corresponding check rules

Pending check: none yet; relies on design review. Board: `DeskAccessTokens`; nav item in `DeskSettingsNav`.
