<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Foundations (Foundations)

- Source: [Foundations.dc.html](../Foundations.dc.html)
- Source hash: `sha256:318a61307d298c0b`
- Page title: Sigo Foundations
- Group: Foundations
- Preview size: 1440 × 3000
- Theme: fixed appearance (the board has no theme attribute)

## State table

Board attributes (`data-props` in the canvas attribute editor):

The board has no attributes.

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | partial | 0 |
| — | web | partial | 0 |
| — | ios | implemented | 0 |
| — | android | implemented | 0 |

State screenshots (run `pnpm design:render Foundations` into `docs/design/export/Foundations/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | fixed | `Foundations/default.fixed.png` |

## Shared components

Does not reference shared components.

## Token

`--radius-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - “SIGO · FOUNDATIONS”
  - h1 “Foundations”
  - p
    - “All boards and code share one set of rules, sourced from”
    - code “packages/design-tokens”
    - “(”
    - code “rules.ts”
    - “,”
    - code “primitives.ts”
    - “). Items with a status come from the 2026-11-27 pane-card plan. The code has not landed yet, so this board is the token change list. Any value on a board that is not listed here counts as drift.”
  - “Existing”
  - “New”
  - “Changed”
  - “Removed”
- section
  - h2 “1 · Color · Desktop / Web”
  - p “Named by meaning, not hue. Blue means “in progress” only, amber means “needs you” only, and the accent has no hue of its own (decision 0176).”
  - “Token”
  - “Dark”
  - “Light”
  - “Usage”
  - “Status”
  - each `{{webColors}}` as `c`
    - “{{c.name}}”
    - “{{c.dark}}”
    - “{{c.light}}”
    - “{{c.usage}}”
    - “{{c.status}}”
- section
  - h2 “2 · Color · iOS”
  - p “Semantics match desktop. Values come from iOS system colors, so amber, green and blue differ slightly from desktop. This is a deliberate platform mapping, not drift. Glass is only used on controls floating above content.”
  - “Token”
  - “Dark”
  - “Light”
  - “Usage”
  - each `{{iosColors}}` as `c`
    - “{{c.name}}”
    - “{{c.dark}}”
    - “{{c.light}}”
    - “{{c.usage}}”
- section
  - h2 “3 · Type scale”
  - p “Desktop minimum is 11px; 10px no longer appears. iOS values follow Dynamic Type text styles: 10pt only for tab bar labels, 14pt only for terminal keycaps (monospace).”
  - “Desktop / Web · Inter”
  - each `{{webType}}` as `t`
    - “{{t.name}}”
    - “{{t.spec}}”
    - “Terminal keeps running on the computer”
  - “iOS · SF Pro (text styles)”
  - each `{{iosType}}` as `t`
    - “{{t.name}}”
    - “{{t.spec}}”
    - “Terminal keeps running on the computer”
- section
  - h2 “4 · Corner radius”
  - p “Use only the steps below. Boards and code always reference tokens (Desktop / Web use var(--radius-*)), never literals. Fixed-height controls use capsules; nested inner radius = outer radius − padding (concentric).”
  - “Desktop / Web”
  - each `{{webRadius}}` as `r`
    - “{{r.name}} · {{r.value}}”
    - “{{r.usage}}”
  - “iOS”
  - each `{{iosRadius}}` as `r`
    - “{{r.name}} · {{r.value}}”
    - “{{r.usage}}”
- section
  - h2 “5 · Elevation”
  - p “On desktop, focus comes from surface lightness and shadow, not strokes. Strokes come in only two kinds: neutral hairline (all cards) and amber (needs you). Shadows barely show in dark mode, so rely on the lightness ladder ground → card-dim → card.”
  - each `{{elevDemos}}` as `d`
    - “{{d.title}}”
    - “elevation-rest”
    - “Unfocused card”
    - “surface-card”
    - “Focused card”
    - “status-attention-ring”
    - “Needs you”
  - “Token”
  - “Value (dark / light)”
  - “Usage”
  - “Status”
  - each `{{elevations}}` as `e`
    - “{{e.name}}”
    - “{{e.value}}”
    - “{{e.usage}}”
    - “{{e.status}}”
- section
  - h2 “6 · Spacing and sizing”
  - p “4px grid. Below are the layout values and control sizes used directly by boards.”
  - “Desktop / Web”
  - “Value”
  - “Usage”
  - “Status”
  - each `{{webLayout}}` as `l`
    - “{{l.name}}”
    - “{{l.value}}”
    - “{{l.usage}}”
    - “{{l.status}}”
  - “iOS”
  - “Value”
  - “Usage”
  - each `{{iosLayout}}` as `l`
    - “{{l.name}}”
    - “{{l.value}}”
    - “{{l.usage}}”
- section
  - h2 “7 · Usage rules”
  - each `{{rules}}` as `g`
    - “{{g.title}}”
    - ul
      - each `{{g.items}}` as `i`
        - li “{{i}}”

## Copy

### Template

- “SIGO · FOUNDATIONS”
- “Foundations”
- “All boards and code share one set of rules, sourced from”
- “packages/design-tokens”
- “(”
- “rules.ts”
- “,”
- “primitives.ts”
- “). Items with a status come from the 2026-11-27 pane-card plan. The code has not landed yet, so this board is the token change list. Any value on a board that is not listed here counts as drift.”
- “Existing”
- “New”
- “Changed”
- “Removed”
- “1 · Color · Desktop / Web”
- “Named by meaning, not hue. Blue means “in progress” only, amber means “needs you” only, and the accent has no hue of its own (decision 0176).”
- “Token”
- “Dark”
- “Light”
- “Usage”
- “Status”
- “2 · Color · iOS”
- “Semantics match desktop. Values come from iOS system colors, so amber, green and blue differ slightly from desktop. This is a deliberate platform mapping, not drift. Glass is only used on controls floating above content.”
- “3 · Type scale”
- “Desktop minimum is 11px; 10px no longer appears. iOS values follow Dynamic Type text styles: 10pt only for tab bar labels, 14pt only for terminal keycaps (monospace).”
- “Desktop / Web · Inter”
- “Terminal keeps running on the computer”
- “iOS · SF Pro (text styles)”
- “4 · Corner radius”
- “Use only the steps below. Boards and code always reference tokens (Desktop / Web use var(--radius-*)), never literals. Fixed-height controls use capsules; nested inner radius = outer radius − padding (concentric).”
- “Desktop / Web”
- “{{r.name}} · {{r.value}}”
- “iOS”
- “5 · Elevation”
- “On desktop, focus comes from surface lightness and shadow, not strokes. Strokes come in only two kinds: neutral hairline (all cards) and amber (needs you). Shadows barely show in dark mode, so rely on the lightness ladder ground → card-dim → card.”
- “elevation-rest”
- “Unfocused card”
- “surface-card”
- “Focused card”
- “status-attention-ring”
- “Needs you”
- “Value (dark / light)”
- “6 · Spacing and sizing”
- “4px grid. Below are the layout values and control sizes used directly by boards.”
- “Value”
- “7 · Usage rules”

### Script (default data and state-switched copy)

- “Existing”
- “New”
- “Changed”
- “Removed”
- “Window base: sidebar, tab bar, bottom bar and gaps between cards sit directly on it.”
- “Unfocused card surface.”
- “Merged into surface-ground; pages no longer have their own base color.”
- “Sidebar no longer has its own base color; it uses surface-ground directly.”
- “Primary text. Also the value of accent (links, text actions, selected controls, focus), which has no hue of its own (decision 0176).”
- “Secondary text and captions.”
- “Dividers inside cards (bottom edge of the card header).”
- “Control strokes and keycaps.”
- “Needs you: status icons and the “Waiting for reply” bar.”
- “Stroke for needs-you cards; focused cards get it too.”
- “In progress. The active hue only ever means this.”
- “Done.”
- “Delete and error.”
- “Page base, terminal page and chat view base.”
- “Base for inset grouped lists and card groups.”
- “Cards, grouped rows, chat bubbles (user messages).”
- “Primary text. Also the value of accent, as on desktop (decision 0176).”
- “Secondary text.”
- “Tertiary text.”
- “Needs you (iOS system amber).”
- “In progress (iOS system tint).”
- “Done (iOS system success hue).”
- “Controls floating above content: nav bar buttons, tab bar, inputs, segmented controls.”
- “Surfaces floating in the window: sidebar, main panel, terminal card, popups, command palette.”
- “Cards and groups inside surfaces: content cards, inset grouped, menus, overlays, toasts.”
- “panel − 6: sidebar and list rows, selected light-gray fill.”
- “card − 6: menu rows, code blocks inside cards, thumbnails, keycaps, inline code.”
- “Message bubbles and message input: a single line is a capsule; stays 24 when wrapping.”
- “Square marks: Space tiles, icon backgrounds, checkboxes; proportional to side length.”
- “Buttons, segmented controls, inputs, dropdowns, badges, avatars, status dots.”
- “Buttons, segmented controls, glass controls.”
- “Small cards inside cards, input shells.”
- “Inset grouped, status cards, request cards.”
- “Sheet top corner radius.”
- “outer−inner”
- “Control inside a card = 22 − padding.”
- “Dark (elevation medium)”
- “Light”
- “Unfocused card: neutral hairline only.”
- “Floating surfaces only: notices, toasts, popovers.”
- “Menus, dropdowns, tooltips, toasts.”
- “Dialogs, command palette.”
- “elevation-floating(iOS)”
- “Floating glass piece: tab bar.”
- “Gap between cards; drops to 4 when there are more than 4 panes.”
- “Gap between the workbench and the window edge, and the sidebar (this used to also govern pane gap).”
- “Left and right padding of page content.”
- “Padding of grouped cards.”
- “Minimum height of list and menu rows.”
- “Settings rows with descriptions.”
- “Card header height.”
- “Button heights sm / default / lg / xl.”
- “Minimum tap area.”
- “Screen margin for lists and sections.”
- “Nav bar height (inline title).”
- “Diameter of round glass nav bar buttons.”
- “Segmented control track / thumb height.”
- “Grouped card corner radius.”
- “Floating tab bar height.”
- “Desktop / Web”
- “Sidebar and main panel float inside the window (panel radius 16, 8 margin on all sides), with a semi-transparent material and a thin stroke. Main content sits directly on the canvas (decision 0055).”
- “Panes are cards: panel radius 16 (same level as the sidebar), pane-gap 6; a single pane is also a card.”
- “Focused = surface-card; unfocused = surface-card-dim; both use elevation-rest (no lift on focus); content does not lose opacity.”
- “Dialogs and command palette = surface-card + panel radius 16 + elevation-modal, with fill-scrim behind.”
- “Glass is only used on controls floating above content; content itself uses opaque cards.”
- “Lists use inset grouped (grouped 22); items that need you get their own card.”
- “Terminal page fills the screen, no card; chat view body uses callout 16 or larger.”
- “Font sizes come only from the section 3 text styles; check layout at accessibility large sizes.”
- “Color meaning (all platforms)”
- “Amber = needs you; active hue = in progress; success hue = done; neutral = idle.”
- “The brand accent is only for brand and interaction, never status.”
- “Unread uses bold titles, not colored dots.”
- “Strokes come in only two kinds: neutral hairline and amber.”
- “Process”
- “Boards use only values from this page; change design-tokens first for new values, then the board.”
- “Tokens marked New / Changed / Removed need a ticket to land in packages/design-tokens.”
