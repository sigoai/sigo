---
component: apps/mobile/src/ui/primitives/bot-avatar/BotAvatar.tsx#BotAvatar
---

# BotAvatar

Deterministic circular halftone dot avatar representing a Bot across mobile list rows, iPad sidebar rows, chat headers, and creation sheets. Used on boards [IOSBotsList](../../../../../../docs/design/IOSBotsList.dc.html) and [IOSBotChat](../../../../../../docs/design/IOSBotChat.dc.html); design decisions [0051](../../../../../../docs/design/decisions/0051-bot-home-and-sidebar.md) and [0053](../../../../../../docs/design/decisions/0053-mobile-bots.md).

## Structure

- Circular container (`borderRadius: size / 2`) filled with `fill-regular` (dimmed when `muted` is true for offline, paused, or quota-exhausted Bots).
- Inner `24x24` SVG path computed deterministically from `botHalftonePath(seed)` in `@sigo/bots/contract`, filled with the selected Bot accent tone (`fg-bot-1` .. `fg-bot-5`) or `fg-subtle` when muted.

## Variants

- `size`: `xs` (`20pt`), `sm` (`28pt`), `md` (`40pt`), `lg` (`52pt`).
- `tone`: `1..5` mapped to `fg-bot-1` .. `fg-bot-5`.

## States

- Default: full-saturation accent halftone dots.
- `muted`: desaturated dots (`fg-subtle`) and dimmed container for offline, paused, or quota-exhausted Bots.

## Props mapping

| Prop    | Code    | Notes                                                       |
| ------- | ------- | ----------------------------------------------------------- |
| `seed`  | `seed`  | Deterministic halftone dot pattern seed                     |
| `tone`  | `tone`  | Accent tone index `1..5` mapped to `fg-bot-1` .. `fg-bot-5` |
| `size`  | `size`  | `xs` / `sm` / `md` / `lg`                                   |
| `muted` | `muted` | Desaturates container and dots for offline/paused/exhausted |

## Tokens

- `fg-bot-1`: Bot accent tone 1
- `fg-bot-2`: Bot accent tone 2
- `fg-bot-3`: Bot accent tone 3
- `fg-bot-4`: Bot accent tone 4
- `fg-bot-5`: Bot accent tone 5
- `fg-subtle`: desaturated dot fill when `muted` is true
- `fill-regular`: circular avatar backdrop fill

## Accessibility

- Decorative graphic (`accessible={false}`); parent rows and headers supply the Bot's accessible name and status.

## Do not

- Never render emojis, cartoons, or stock avatars in place of the deterministic halftone mark.
- Never hardcode literal hex colors; always read `fg-bot-1` .. `fg-bot-5` and `fg-subtle` from theme tokens.
