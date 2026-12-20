---
board: DeskModels
component: apps/desktop/src/settings/ModelsSettingsPage.tsx#ModelsSettingsPage
ticket: SIGO-1120
---

# ModelsSettingsPage (Native Desktop)

Native Settings `Models` section (`DeskModels.dc.html`, Decisions 0132 & 0158, `DU-015`).

## Structure

- Renders inside the scrollable right column of the Settings window with zero `sigo.webview` usage.
- Intro caption explaining coding plans and locally encrypted API keys.
- Empty quick-start card (`Anthropic key`, `OpenRouter key`, `Add provider`) when no Computer has a connected coding plan or credential.
- Per-Computer sections (`This computer`, `Cloud computer`, offline computers) with `Add provider` button, Coding plan rows (`Sign in` via `StartCodingPlanSignIn`), and API key rows (status dot, last-4 mask, live balance, `Replace key`, click to manage).
- All secondary flows expand inline via `AddProviderInlinePanel` in the right column (no stacked modal).

## Variants

- Signed-out guidance card routing to `Account and devices`.
- Loading (`role="status"`), Error (`role="alert"` + `Try again`), Empty quick-start, Connected, and Attention (`Sign in`, `Replace key`, `Out of credit`) states.

## States

- `platform`: desktop / web
- `view`: empty / connected / attention / loading / error

## Props mapping

| Board prop | Component prop                                       | Notes                                              |
| ---------- | ---------------------------------------------------- | -------------------------------------------------- |
| `platform` | native desktop                                       | Rendered natively inside the Settings window       |
| `view`     | `initialEntries` / `initialLoading` / `initialError` | Drives empty, connected, attention, loading, error |

## Tokens

- `surface-card`, `fill-regular`, `accent`, `fg`, `fg-muted`, `fg-subtle`, `line-hair`, `status-attention`, `status-done`, `radius-card`, `text-body`, `text-label`.

## Accessibility

- Loading region uses `role="status"`; error region uses `role="alert"`.
- Every provider row and action button exposes `role="button"`, `focusable`, and explicit `accessibilityLabel`.

## Do not

- Do not stack a modal dialog on top of the Settings window; expand `AddProviderInlinePanel` inline.
- Do not store API key plaintext in any view-model slice, snapshot, or log.
