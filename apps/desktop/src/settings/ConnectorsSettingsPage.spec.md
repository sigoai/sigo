---
board: DeskConnectors
component: apps/desktop/src/settings/ConnectorsSettingsPage.tsx#ConnectorsSettingsPage
ticket: SIGO-1364
---

# ConnectorsSettingsPage (Native Desktop)

What each computer is signed in to, who uses it, and where a sign-in is ended (`DeskConnectors.dc.html`, Decision 0218).

## Structure

- One group per computer. A connection is its mark, its service, the account with the state in words, and the Bots that use it with their level.
- The button that fixes a row is on the row (`Reconnect`, `Review`); `Sign in again` and `Disconnect…` are behind the dots.
- `Disconnect…` asks first and names every Bot that loses the connection. What is left to do at the service stands above the groups until it is dismissed.
- `Reconnect`, `Review` and `Sign in again` open the dialog of Bot settings over the main window (`/computers/<environmentId>/connectors/<id>`). This page reads its computers again when that dialog is gone.

## Variants

- Signed out, loading, slow, error, empty, connected, offline computer.

## States

- `platform`: desktop / web
- `view`: list / menu / broken / empty / loading / slow / error / disconnect / disconnecting / disconnectUnused / notConfirmed

## Props mapping

| Board prop | Component prop       | Notes                                  |
| ---------- | -------------------- | -------------------------------------- |
| `platform` | native desktop       | Drawn in the Settings window           |
| `view`     | `source` / `initial` | Fixtures only; `menu` is a native menu |

## Tokens

- `surface-pane`, `line`, `fill-regular`, `fill-hover`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `text-body`, `text-label`.

## Accessibility

- A row is a group named with its service, account and state. Its buttons name the service and the account.
- The question is an `alertdialog`, and `Cancel` has the keyboard first.

## Do not

- Do not add a connector here. The empty page leads to a Bot.
- Do not draw a second sign-in or review dialog natively.
- Do not use a tinted card or a colored edge for a state.
