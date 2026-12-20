---
component: apps/web/src/ui/dialog.tsx#DialogContent
---

# Dialog

Modal dialog container built on Radix Dialog with stacked overlay coordination and 0055/0056 panel chrome, shared by [DeskNewTerminal](../../../../docs/design/DeskNewTerminal.dc.html), [DeskAddPhone](../../../../docs/design/DeskAddPhone.dc.html), and [DeskPalette](../../../../docs/design/DeskPalette.dc.html).

## Structure

- Overlay (`DialogOverlay`): full-viewport scrim using `fill-scrim` at `z-modal - 1`; rendered only for the topmost dialog in the modal stack.
- Content (`DialogContent`): `rounded-panel` (16px) container on `surface-card`, `elevation-modal` drop shadow plus a `0.5px` `line-hair` outline, desktop horizontal inset `calc(100% - 2rem)` capped by `size`.
- Close button (`data-slot="dialog-close"`): 28px circular (`rounded-capsule`) button on `fill-regular` with `fg-subtle` icon at top-right (`top-4.5 right-4`), hidden when `showCloseButton={false}`.
- Header / Title / Description / Footer: optional layout helpers for standard dialogs; custom-layout dialogs pass `p-0 gap-0`.

## Variants

- `size`: `sm` (420px), `default` (480px), `lg` (560px), `wide` (640px), `xl` (720px), `palette` (680px).
- `anchor`: `center` (vertically centered, default) or `top` (anchored near top of viewport for variable-height dialogs).

## States

- `open`: true / false

Opening registers the dialog in the modal stack so nested dialogs transfer the scrim cleanly; closing restores focus to the trigger unless overridden by `onCloseAutoFocus`.

## Props mapping

| Board | Code               | Notes                                                                                          |
| ----- | ------------------ | ---------------------------------------------------------------------------------------------- |
| —     | `size`             | Maps desktop modal widths (`lg` = 560px, `palette` = 680px)                                    |
| —     | `anchor`           | `top` for command palette and form dialogs, `center` for standard modals                       |
| —     | `showCloseButton`  | Toggles the built-in 28px circular close button                                                |
| —     | `overlayClassName` | Classes for this dialog's scrim, such as Settings' lighter `fill-scrim` at 55% (decision 0164) |

## Tokens

- `surface-card`: modal container background
- `fg`: primary dialog text
- `fg-muted`: dialog description text
- `fg-subtle`: close button icon color
- `fill-regular`: close button background
- `fill-strong`: close button hover background
- `fill-scrim`: modal backdrop overlay
- `line-hair`: `0.5px` modal outline ring
- `line-focus`: keyboard focus ring
- `radius-panel`: modal corner radius (16px)
- `radius-capsule`: circular close button and footer action buttons
- `elevation-modal`: modal drop shadow

## Accessibility

Radix Dialog manages `role="dialog"`, `aria-modal`, focus trap, Escape dismissal, and outside-pointer dismissal. Callers must provide `DialogTitle` (visible or `sr-only`); the built-in close button carries `<span className="sr-only">Close</span>`.

## Do not

- Do not dim modal content or add heavy 1px borders around the panel when `line-hair` outline is present.
- Do not bypass `DialogPortal` or `usePortalContainer` when mounting modals inside scoped containers.

## Deviations

None.
