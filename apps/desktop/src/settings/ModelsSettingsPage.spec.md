---
board: DeskModels
component: apps/desktop/src/settings/ModelsSettingsPage.tsx#ModelsSettingsPage
ticket: SIGO-1120
---

# ModelsSettingsPage (Native Desktop)

What Bots think with, per computer (`DeskModels.dc.html`, Decisions 0132 and 0167).

## Structure

- One group per computer: API keys, then coding plans, then `Offline` or `Nothing connected` when there is nothing to show.
- A provider that works is its name and the Bots that use it. Pressing it opens its key.
- A provider that doesn't work says what happened and which Bots it stops, with the one button that fixes it (`Replace key`, `Add credit`, `Sign in`).
- `Add provider` in the header, and every page after it, is `AddProviderInlinePanel` in place of this page.
- Nothing connected yet: one sentence and the four usual providers.

## Variants

- Signed out, loading, error with `Try again`, empty, connected, attention.

## States

- `platform`: desktop / web
- `view`: connected / empty / attention / loading / slow / error

`slow` is loading for more than 10 seconds: it names the computer it waits for and offers `Try again`.

## Props mapping

| Board prop | Component prop                                       | Notes                        |
| ---------- | ---------------------------------------------------- | ---------------------------- |
| `platform` | native desktop                                       | Drawn in the Settings window |
| `view`     | `initialEntries` / `initialLoading` / `initialError` | Fixtures only                |

## Tokens

- `surface-pane`, `fill-hover`, `accent`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `fill-regular`, `radius-capsule`, `text-body`, `text-label`.

## Accessibility

- Loading uses `role="status"`, errors use `role="alert"`.
- A fix button names its provider, and pressing it does not also open the row.

## Do not

- Do not add status dots, key digits or balances to the list. They are on the provider's own page.
- Do not store API key plaintext in a view model, snapshot or log.
