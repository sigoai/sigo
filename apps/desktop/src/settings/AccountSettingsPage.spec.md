---
board: DeskAccount
component: apps/desktop/src/settings/AccountSettingsPage.tsx#AccountSettingsPage
---

# AccountSettingsPage (Native Desktop)

Who you are, and what belongs to you (`DeskAccount.dc.html`, Decision 0167). The only place to sign in.

## Structure

- `AccountPanel` (`account/AccountPanel.tsx`): a face, a name, one line, and `Sign out`. Signed out, the same place says how to sign in; `Use your own server` opens a field on the page.
- One line for each device that just connected: `It was me` keeps it, `Disconnect it` removes it in one press. Neither is filled, because Sigo cannot know which is right.
- Rows for `Plan`, `Devices` and `Personal access tokens`, each with its value, each a page inside this one.
- `Delete account…` is behind the dots in the header.

## Variants

- Signed out, signing in, and failed show no rows and no dots.

## States

- `account`: signedIn / signedOut / signingIn / failed / cliLinked
- `selfHost`: true / false
- `notice`: none / newDevice / environmentTaken / keyChanged
- `menu`: true / false
- `platform`: desktop / web

The app has no data yet for `environmentTaken` and `keyChanged`. `menu` is a native `NSMenu`, so a fixture picture does not show it.

## Props mapping

| Board prop | Component prop                               | Notes                                    |
| ---------- | -------------------------------------------- | ---------------------------------------- |
| `account`  | `account().phase`, `linkedNoticeAccount`     | `SigoAccount` snapshot                   |
| `selfHost` | `account().official`, `account().serverHost` | Named after the sign-in provider         |
| `notice`   | `devices`                                    | Unconfirmed devices from the Host daemon |
| `menu`     | native menu                                  | -                                        |
| `platform` | native desktop                               | Drawn in the Settings window             |

## Tokens

- `surface-pane`, `fill-strong`, `fill-regular`, `fill-faint`, `line-well`, `fill-hover`, `fill-primary`, `fg-on-primary`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `line-focus`, `radius-capsule`, `radius-row`, `text-body`, `text-label`.

## Accessibility

- The line under the name is a `status`, and an `alert` when sign-in failed. A row reads its name, then its value.

## Do not

- Do not ask for confirmation on `No, revoke`: that path stays one press, and `Restore` under Devices undoes it.
- Do not show a row's value before it is known.
