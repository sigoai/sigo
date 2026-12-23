---
board: DeskAccessTokens
component: apps/desktop/src/settings/AccessTokensSettingsPage.tsx#AccessTokensSettingsPage
ticket: SIGO-1120
---

# AccessTokensSettingsPage (Native Desktop)

Personal access tokens, a page inside Account (`DeskAccessTokens.dc.html`, Decisions 0100 and 0167).

## Structure

- `SettingsPageFrame` with a way back to Account. `Create token` sits in the header once there is a token.
- One row per token: its name, one word about it (`Used today`, `Never used`, `Expires in 3 days`, `Expired`) and a dots button. The native menu shows the prefix and the dates, then `Revoke…`, or `Delete` for an expired token.
- `create`, `created` and `revoke` are small dialogs over the page (`AccessTokensInlineViews.tsx`).

## Variants

- Signed out: one sentence and `Sign in`.
- Signed in with a token: says that a token can't manage other tokens.
- Loading, error with `Try again`, empty with `Create token`, list.

## States

- `platform`: desktop / web
- `view`: empty / list / menu / create / noExpiry / created / revoke / limit / loading / error

`menu` is a native `NSMenu`, so a fixture picture does not show it.

## Props mapping

| Board prop | Component prop                                                                              | Notes                        |
| ---------- | ------------------------------------------------------------------------------------------- | ---------------------------- |
| `platform` | native desktop                                                                              | Drawn in the Settings window |
| `view`     | `initialTokens`, `initialInlineView`, `initialExpiryDays`, `initialLoading`, `initialError` | Fixtures only                |

## Tokens

- `surface-pane`, `surface-popover`, `surface-float`, `fill-faint`, `fill-regular`, `line-well`, `fill-hover`, `fill-primary`, `fg-on-primary`, `accent`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `line-focus`, `radius-panel`, `radius-row`, `radius-capsule`, `text-body`, `text-label`, `font-mono`.

## Accessibility

- Revoke is an `alertdialog`. Loading uses `role="status"`, errors use `role="alert"`.
- The dots button names its token.

## Do not

- Do not create tokens with an Account JWT or a personal access token. Creation is `SESSION_ONLY` with a native confirmation.
- Do not keep a new token's plaintext in a view model, snapshot or log. It is wiped on `Copy and close` or unmount, so only `Copy and close` closes that dialog.
