---
board: DeskAddProvider
component: apps/desktop/src/settings/AddProviderInlinePanel.tsx#AddProviderInlinePanel
ticket: SIGO-1120
---

# AddProviderInlinePanel (Native Desktop)

Connects a provider and looks after its key (`DeskAddProvider.dc.html`, ADR-0070, Decision 0167). Pages inside Models, with a way back.

## Structure

- `list`: plans you already pay for, API keys, your own server. A menu in the header picks the computer. A provider that is already connected opens `manage`.
- `connect`, `filled`, `wrongProvider`, `verifying`, `failed`, `replace`: one key field (`AddProviderKeyForm.tsx`). One quiet line under it says where the key stays, what is being checked, or what went wrong.
- `custom`: address, optional key, API kind, model. `Find models` asks the server; there is no made-up list.
- `connected`: what can be used now, and `Done`.
- `manage`: status, key, Bots, spending, `Check`, `Disconnect…`.
- `disconnect`: a dialog. When Bots use the key it also picks the model they switch to, because the computer refuses to delete a key in use.

## Variants

- 11 steps, and 6 failures on the key form.

## States

- `platform`: desktop / web
- `step`: list / connect / filled / wrongProvider / verifying / failed / connected / custom / manage / replace / disconnect
- `error`: invalidKey / outOfCredit / rateLimited / modelUnavailable / toolUnsupported / network

## Props mapping

| Board prop | Component prop              | Notes                                                              |
| ---------- | --------------------------- | ------------------------------------------------------------------ |
| `platform` | native desktop              | A page in the Settings window                                      |
| `step`     | `initialStep`, `initialKey` | `filled` and `wrongProvider` are `connect` with a key in the field |
| `error`    | `initialError`              | Fixtures only, with `step === "failed"`                            |

## Tokens

- `surface-pane`, `surface-popover`, `fill-faint`, `fill-hover`, `fill-primary`, `fg-on-primary`, `accent`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `line-focus`, `status-attention`, `radius-panel`, `radius-row`, `radius-inner`, `text-body`, `text-label`, `font-mono`.

## Accessibility

- Key fields are masked, with autocorrect and capitals off. The line under the field is a `status`; errors elsewhere are an `alert`. Disconnect is an `alertdialog`.

## Do not

- Do not keep a key anywhere but the form's own signal. It is cleared when saved, when the step changes and on unmount.
- Do not send a rejected key again until it changes.
