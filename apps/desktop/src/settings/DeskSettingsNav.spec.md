---
board: DeskSettingsNav
component: apps/desktop/src/settings/DeskSettingsNav.tsx#DeskSettingsNav
ticket: SIGO-1119
---

# DeskSettingsNav (Native Desktop)

Sidebar of the native Settings window (Decisions 0167 and 0267).

## Structure

- A `tablist` of 30-point rows, `General`, `Appearance`, `Keyboard`, `Devices`, `Models` and `Connectors`, on the window's own surface. The window draws the line beside it (Decision 0180).
- The account sits at the bottom: an initial and the account name, or a person icon and `Sign in`.
- `Plan` and `Personal access tokens` are pages inside Account, so they keep the account row selected. `Add phone` is a page inside Devices.

## Variants

- Signed in (`signedIn=true`): initial and account name.
- Signed out (`signedIn=false`): person icon and `Sign in`. There is no `Devices`, because its page needs an account.

## States

- `page`: general / appearance / keyboard / devices / models / connectors / account
- `signedIn`: true / false
- `platform`: desktop / web

`connectors` (decision 0218) is `ConnectorsSettingsPage`.

## Props mapping

| Board prop       | Component prop   | Notes                                                |
| ---------------- | ---------------- | ---------------------------------------------------- |
| `page`           | `activeSection`  | A page inside another selects the row that holds it  |
| `signedIn`       | `signedIn`       | Changes the account row                              |
| `platform`       | native desktop   | Always the native list                               |
| `computerNotice` | `computerNotice` | Shows an 8-point `status-attention` dot on `General` |
| `deviceWaiting`  | `deviceWaiting`  | The same dot on `Devices`                            |

## Tokens

- `fill-hover`, `fill-selected`, `fill-strong`, `fg`, `fg-muted`, `fg-subtle`, `line-focus`, `status-attention`, `radius-row`, `radius-capsule`, `text-body`, `text-caption`.

## Accessibility

- Outer rail uses `role="tablist"` with `accessibilityLabel="Settings sections"`.
- The account row and section rows use `role="tab"`, `focusable`, `accessibilityLabel`, and `accessibilityState={{ selected }}`, supporting `ArrowUp`, `ArrowDown`, `Home`, `End`, `Enter`, and `Space`.

## Do not

- Do not render a `Labs` item (`Decision 0143`), `Terminal` or `Notifications` (`Decision 0167`).
- Do not mount a `WKWebView` or browser settings frame inside Settings (`Decision 0158`).
