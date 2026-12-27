---
component: apps/web/src/ui/brand-marks.tsx#BrandMark
---

# BrandMark

Bare monochrome brand glyph for model providers and connectors in Bot settings ([DeskBotChat](../../../../docs/design/DeskBotChat.dc.html) `panel=settings`). Follows decision [0134](../../../../docs/design/decisions/0134-light-palette-grouped-surfaces-and-airy-chat.md): marks are bare and monochrome, with no tile behind them. Coding plans use `AgentMark` instead.

## Structure

- Root: `<svg aria-hidden="true" fill="currentColor">` with the brand's own `viewBox` and one `<path>` filled with the even-odd SVG rule, `data-slot="brand-mark"`, `data-brand={brand}`.
- Default size `size-4`; callers may override with `className`. Colour comes from the surrounding text colour.

## Variants

- `brand`: `anthropic`, `openai`, `gemini` (model providers); `github`, `linear`, `sentry`, `notion`, `vercel`, `cloudflare`, `slack` (connectors, drawn through `ConnectorMark`).

## States

None. A mark never carries status; status lives in the row's dot and text.

## Props mapping

| Board                                           | Code    | Notes                  |
| ----------------------------------------------- | ------- | ---------------------- |
| `marks.anthropic` / `openai` / `gemini`         | `brand` | Bot model API key rows |
| `glyphs.github` / `linear` / `sentry` / `slack` | `brand` | Connectors rows        |

## Tokens

- `fg` (via `currentColor` from the parent row)

## Accessibility

Decorative (`aria-hidden="true"`); the provider or service name next to it is the accessible label.

## Do not

- Do not put the mark on a tile or fill it with brand colours.
- Do not use a mark to show connection or readiness status.
- Do not ship the Linear, Sentry, and Slack paths without replacing them with the vendors' official SVGs.
