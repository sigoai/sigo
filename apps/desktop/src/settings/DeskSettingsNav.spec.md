---
board: DeskSettingsNav
component: apps/desktop/src/settings/DeskSettingsNav.tsx#DeskSettingsNav
ticket: SIGO-1119
---

# DeskSettingsNav (Native Desktop)

> [Decision 0167](../../../../docs/design/decisions/0167-settings-window-on-s2.md) redraws this board. States and props below match it; the rest describes today's code and changes with it.

Left-rail section navigation for the native 960x680 Desktop Settings dialog (`Decision 0039`, `Decision 0069`, `Decision 0080`, `Decision 0152`, `Decision 0158`).

## Structure

- Vertical `tablist` container (`px-2`, `gap-0.5`, `select-none`) inside the `208px` left rail (`surface-card-dim`, `border-r border-line-hair`).
- Top Account card (`46px` tall): `28px` circular avatar initial (or `user` icon when signed out), account name + `Account` subtitle, and plan tag pill (`Free` / `Pro` / `Max`) when signed in.
- Nine `30px` section rows below: `General`, `Appearance`, `Shortcuts`, `Terminal`, `This computer` (with optional `8px` `status-attention` dot), `Updates`, `Plan and usage`, `Models`, and `Personal access tokens` (hidden when signed out).

## Variants

- Signed in (`signedIn=true`): shows account initial, account name, plan tag pill, and `Personal access tokens`.
- Signed out (`signedIn=false`): shows placeholder user icon, `Not Signed In`, omits plan tag and `Personal access tokens`.

## States

- `page`: general / appearance / terminal / shortcuts / notifications / account / plan / models / tokens
- `signedIn`: true / false
- `platform`: desktop / web
- `planTag`: Free / Pro / Max

`tokens` is hidden when `signedIn=false`. `computerNotice` puts the attention dot on `General`; code still shows it on `This computer`, which leaves the list together with `Updates`.

## Props mapping

| Board prop       | Component prop   | Notes                                                                                 |
| ---------------- | ---------------- | ------------------------------------------------------------------------------------- |
| `page`           | `activeSection`  | Supports all 10 sections (`general`..`tokens`, normalizing `keyboard` to `shortcuts`) |
| `signedIn`       | `signedIn`       | Controls Account card state and `Personal access tokens` visibility                   |
| `platform`       | native desktop   | Always desktop-native; includes desktop-only sections per Decision 0158               |
| `planTag`        | `planTag`        | `Free` neutral pill; `Pro` / `Max` accent pill                                        |
| `computerNotice` | `computerNotice` | Shows `8px` `status-attention` dot on `This computer`                                 |

## Tokens

- `surface-card-dim`, `fill-faint`, `fill-hover`, `fill-selected`, `fill-strong`, `accent`, `accent-dim`, `fg`, `fg-muted`, `fg-subtle`, `status-attention`, `line-hair`, `radius-row`, `radius-capsule`, `text-body`, `text-label`, `text-caption`.

## Accessibility

- Outer rail uses `role="tablist"` with `accessibilityLabel="Settings sections"`.
- Account card and section rows use `role="tab"`, `focusable`, `accessibilityLabel`, and `accessibilityState={{ selected }}`, supporting `ArrowUp`, `ArrowDown`, `Home`, `End`, `Enter`, and `Space`.

## Do not

- Do not render a `Labs` item (`Decision 0143`), or `Notifications` before its page exists (`Decision 0167`).
- Do not mount a `WKWebView` or browser settings frame inside Settings (`Decision 0158`).
