---
board: DeskAddProvider
component: apps/desktop/src/settings/AddProviderInlinePanel.tsx#AddProviderInlinePanel
ticket: SIGO-1120
---

# AddProviderInlinePanel (Native Desktop)

Inline right-column provider setup, custom endpoint, management, replacement, and disconnect flow inside `ModelsSettingsPage` (`DeskAddProvider.dc.html`, Decisions 0039 & 0158, `DU-015`).

## Structure

- Expands inline inside the 720px Settings right column (no stacked modal over `SettingsDialog`).
- Header with conditional back button (`Back to providers`), dynamic title, and `Close` icon button.
- Step-driven body:
  - `list`: Coding plans, BYOK API key providers, and Self-hosted Custom endpoint.
  - `connect` / `filled` / `wrongProvider` / `verifying` / `failed` / `replace`: masked secure `<Input masked>` field, prefix mismatch detector, verification status, 6 typed error states, and privacy guarantee copy.
  - `custom`: Base URL, OpenAI/Anthropic protocol radiogroup, optional masked API key, `Discover` models action, and selectable model listbox.
  - `manage`: Status dot, masked last-4 (`••••last4`), encryption locality, Bot usage, optional balance, `Disconnect`, `Check again`, and `Replace key`.
  - `disconnect`: Affected Bots notice and destructive `Disconnect <Provider>` confirmation.
  - `connected`: Success confirmation with `Done` button.

## Variants

- All 11 steps (`list`, `connect`, `filled`, `wrongProvider`, `verifying`, `failed`, `connected`, `custom`, `manage`, `replace`, `disconnect`) and 6 failure modes (`invalidKey`, `outOfCredit`, `rateLimited`, `modelUnavailable`, `toolUnsupported`, `network`).

## States

- `platform`: desktop / web
- `step`: list / connect / filled / wrongProvider / verifying / failed / connected / custom / manage / replace / disconnect
- `error`: invalidKey / outOfCredit / rateLimited / modelUnavailable / toolUnsupported / network

## Props mapping

| Board prop | Component prop | Notes                                                  |
| ---------- | -------------- | ------------------------------------------------------ |
| `platform` | native desktop | Inline right-column expansion (Decision 0039)          |
| `step`     | `initialStep`  | Drives every step deterministically in fixtures        |
| `error`    | `initialError` | Drives all 6 failure messages when `step === "failed"` |

## Tokens

- `surface-card`, `fill-regular`, `fill-selected`, `accent`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `line-hair`, `status-attention`, `status-done`, `radius-card`, `radius-row`, `text-body-lg`, `text-body`, `text-label`, `text-caption`.

## Accessibility

- API key inputs use native `masked` secure text entry with `autoCorrect={false}`, `autoCapitalize="none"`, and explicit `accessibilityLabel`.
- Protocol selector uses `role="radiogroup"`; custom model list uses `role="listbox"` and `role="option"` with `accessibilityState={{ selected }}`; errors use `role="alert"`.

## Do not

- Do not stack a second modal dialog on top of `SettingsDialog`.
- Do not write API key plaintext to any view-model slice, snapshot, log, or automation payload; clear the local input signal immediately on submit, cancel, or unmount.
