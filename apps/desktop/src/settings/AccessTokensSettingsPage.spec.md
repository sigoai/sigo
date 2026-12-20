---
board: DeskAccessTokens
component: apps/desktop/src/settings/AccessTokensSettingsPage.tsx#AccessTokensSettingsPage
ticket: SIGO-1120
---

# AccessTokensSettingsPage (Native Desktop)

Native Settings `Personal access tokens` section (`DeskAccessTokens.dc.html`, Decisions 0100 & 0158, `DU-015`).

## Structure

- Renders inside the scrollable right column of the Settings window with zero `sigo.webview` usage.
- Lists token metadata (name, `displayPrefix`, created date, last used, expiry status/warning, `Revoke` / `Delete`).
- All secondary flows expand inline in the right column (no stacked modals):
  - `create` / `noExpiry` / `limit`: Name field (1..=64), Expiration radiogroup (`7 days`, `30 days`, `90 days`, `1 year`, `No expiry`), no-expiry warning note, password-like security note, 50-token limit alert, and `Create token` (routed through native confirmation broker, SESSION_ONLY).
  - `created`: One-time display of the newly created plaintext token with `Copy`, CLI snippet copy, and `Done` (wiping the secret immediately).
  - `revoke`: Inline `alertdialog` confirmation for active tokens; instant delete for expired tokens.

## Variants

- Signed-out guidance card routing to `Account and devices`.
- Interactive-session-required notice when signed in via a Personal access token.
- Loading, Error, Empty (with CLI/API usage snippets), List, Create, No expiry, Created, Revoke, and Limit states.

## States

- `platform`: desktop / web
- `view`: empty / list / create / noExpiry / created / revoke / limit / loading / error

## Props mapping

| Board prop | Component prop                                                                              | Notes                                        |
| ---------- | ------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `platform` | native desktop                                                                              | Rendered natively inside the Settings window |
| `view`     | `initialTokens`, `initialInlineView`, `initialExpiryDays`, `initialLoading`, `initialError` | Drives all 9 board views deterministically   |

## Tokens

- `surface-card`, `fill-regular`, `fill-strong`, `accent`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `line-hair`, `status-attention`, `radius-card`, `radius-row`, `radius-capsule`, `text-body-lg`, `text-body`, `text-label`, `text-caption`, `font-mono`.

## Accessibility

- Expiration selector uses `role="radiogroup"`; revoke confirmation uses `role="alertdialog"`; loading uses `role="status"`; errors use `role="alert"`.
- Every button and input exposes explicit `accessibilityLabel`.

## Do not

- Do not allow creating tokens with an Account JWT or Personal access token; enforce `SESSION_ONLY` + native confirmation.
- Do not persist or expose created token plaintext in any view-model slice, snapshot, or log; wipe immediately on `Done` or unmount.
