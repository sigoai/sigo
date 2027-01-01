---
component: apps/mobile/src/ui/primitives/bot-avatar/BotAvatar.tsx#BotAvatar
---

# BotAvatar

Deterministic circular halftone dot avatar representing a Bot across mobile list rows, iPad sidebar rows, chat headers, and creation sheets. Used on boards [IOSBotsList](../../../../../../docs/design/IOSBotsList.dc.html) and [IOSBotChat](../../../../../../docs/design/IOSBotChat.dc.html); design decisions [0051](../../../../../../docs/design/decisions/0051-bot-home-and-sidebar.md), [0053](../../../../../../docs/design/decisions/0053-mobile-bots.md) and [0269](../../../../../../docs/design/decisions/0269-bots-that-work-move-on-one-beat.md).

## Structure

- Only the dots, without a plate behind them (decision 0225).
- A `24x24` SVG path computed deterministically from `botHalftonePath(seed, grid)` in `@sigo/bots/contract`, filled with the selected Bot accent tone (`fg-bot-1` .. `fg-bot-5`) or `fg-subtle` when muted.

## Variants

- `size`: `xs` (`16pt`), `sm` (`22pt`), `bar` (`32pt`, in `PageTitle`), `md` (`44pt`, a row of the Bots list), `lg` (`52pt`), `xl` (`64pt`).
- `tone`: `1..5` mapped to `fg-bot-1` .. `fg-bot-5`.

## States

- Default: full-saturation accent halftone dots.
- `muted`: gray dots (`fg-subtle`) at 55% for offline, paused, or quota-exhausted Bots.
- `working`: its dots close to its brightest spot and open again in 1.7 s, 30 pictures a second, then rest. All Bots share one beat of 3 s. The 26 pictures lie side by side in one SVG that is drawn once, and only that strip moves, forward and back. It stands still when `muted` and with reduced motion.

## Props mapping

| Prop    | Code      | Notes                                                                                                              |
| ------- | --------- | ------------------------------------------------------------------------------------------------------------------ |
| `seed`  | `seed`    | Deterministic halftone dot pattern seed                                                                            |
| `tone`  | `tone`    | Accent tone index `1..5` mapped to `fg-bot-1` .. `fg-bot-5`                                                        |
| `size`  | `size`    | `xs` / `sm` / `bar` / `md` / `lg` / `xl`                                                                           |
| `muted` | `muted`   | Gray, faded dots for offline/paused/exhausted                                                                      |
| `row`   | `row`     | Its place in a list: 0.07 s later for each row, at most 0.5 s                                                      |
| `state` | `working` | `working` on the board. Only where the mark stands for the Bot itself: its row in the list and the bar of its page |

## Tokens

- `fg-bot-1`: Bot accent tone 1
- `fg-bot-2`: Bot accent tone 2
- `fg-bot-3`: Bot accent tone 3
- `fg-bot-4`: Bot accent tone 4
- `fg-bot-5`: Bot accent tone 5
- `fg-subtle`: desaturated dot fill when `muted` is true

## Accessibility

- Decorative graphic (`accessible={false}`); parent rows and headers supply the Bot's accessible name and status.

## Do not

- Never render emojis, cartoons, or stock avatars in place of the deterministic halftone mark.
- Never pass `working` beside a Task, in a card, a menu or the conversation.
- Never hardcode literal hex colors; always read `fg-bot-1` .. `fg-bot-5` and `fg-subtle` from theme tokens.
