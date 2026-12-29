<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Foundations (Foundations)

- Source: [Foundations.dc.html](../Foundations.dc.html)
- Source hash: `sha256:111fa8b3f1b2bfb1`
- Page title: Sigo Foundations
- Group: Foundations
- Preview size: 1440 × 3024
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |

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
| default | dark | `Foundations/default.dark.png` |
| default | light | `Foundations/default.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.who}}, quiet={{m.off}}, size=16)
- **StateMark** (theme={{theme}}, state={{m.state}})
- **MarkIcon** (theme={{theme}}, platform=desk, who=claude, size=18)
- **MarkIcon** (theme={{theme}}, platform=ios, who=claude, size=26)
- **MarkIcon** (theme={{theme}}, platform=ios, who={{r.who}}, size=24)
- **StateMark** (theme={{theme}}, platform=ios, size=16, state=working)
- **PhoneTabs** (theme={{theme}}, platform=ios, tab=terminals, terminals=2, bots=1)

## Token

`--accent`, `--danger`, `--elevation-composer`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-active`, `--status-attention`, `--status-done`, `--status-idle`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-grouped`, `--surface-pane`, `--surface-pane-dim`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - h1 “Foundations”
  - p “Few surfaces, one type family, one color that calls. What you see here is all a board may use; anything else is a mistake or a new token.”
- section
  - h2 “Surfaces”
  - p “The window is the ground, a page is a card on it, and what floats is lighter than the page. Three steps, no more.”
  - each `{{surfaces}}` as `s`
    - “{{s.name}}”
    - “{{s.use}}”
  - “surface-card”
  - “Cards and lists, no outline, no shadow”
  - “surface-grouped”
  - “The page behind them”
- section
  - h2 “Color”
  - p “Gray carries the interface. Red calls, and nothing else is red except an error and what destroys something. The accent has no hue of its own: it is the text color, and a fill, a weight or an underline says what is chosen or can be followed.”
  - each `{{colors}}` as `c`
    - “{{c.name}}”
    - “{{c.use}}”
- section
  - h2 “Type”
  - p “Size and weight carry the order of things, never color alone. Regular reads, medium names, semibold is the one title.”
  - each `{{deskType}}` as `t`
    - “{{t.size}}”
    - “{{t.text}}”
  - each `{{phoneType}}` as `t`
    - “{{t.size}}”
    - “{{t.text}}”
- section
  - h2 “Shape, depth and space”
  - p “A corner is the outer corner minus the padding. A control that is pressed is a capsule. Only what floats has a shadow.”
  - each `{{radii}}` as `r`
    - “{{r.name}}”
    - “{{r.use}}”
  - each `{{shadows}}` as `r`
    - “{{r.name}}”
    - “{{r.use}}”
  - each `{{spaces}}` as `s` “{{s.name}}”
- section
  - h2 “Parts”
  - p “Every screen is made of these. One filled button, options that are all alike, and a mark for whoever does the work.”
  - h3 “Buttons”
  - button type=“button” “Create worktree”
  - button type=“button” “Wait for Android”
  - button type=“button” “Later”
  - button type=“button” “Remove”
  - button type=“button” “Create”
  - h3 “State marks”
  - each `{{marks}}` as `m`
    - component **MarkIcon**
    - “{{m.text}}”
    - if `{{m.state}}`
      - component **StateMark**
    - “{{m.note}}”
  - h3 “Fields”
  - each `{{fields}}` as `f`
    - label
      - “{{f.label}}”
      - “{{f.text}}”
      - if `{{f.error}}` “{{f.error}}”
  - h3 “Menu”
  - div role=“menu” aria-label=“Agent”
    - each `{{menu}}` as `m`
      - button role=“menuitem” type=“button”
        - svg
        - “{{m.text}}”
        - “{{m.note}}”
  - h3 “A card that asks”
  - article aria-label=“SIGO-13 wrap-up”
    - header
      - component **MarkIcon**
      - “SIGO-13 wrap-up”
      - “sigo · MacBook Pro”
      - “12m”
    - p “Mark the Android items as unverified and move on to done?”
    - p “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
    - div role=“group” aria-label=“Options”
      - button type=“button” “Mark as unverified”
      - button type=“button” “Wait for Android”
  - article aria-label=“Audit terminal shortcuts”
    - header
      - component **MarkIcon**
      - “Audit terminal shortcuts”
      - “sigo · MacBook Pro”
      - “1h”
    - p “Two wrong shortcuts are fixed”
    - p “Split left, and reopen closed tab. The other 44 already matched the keymap.”
    - button type=“button” “Open a pull request”
    - button type=“button” “Explain it to me”
  - each `{{phoneRows}}` as `r`
    - component **MarkIcon**
    - “{{r.text}}”
    - if `{{r.needs}}`
      - span role=“img” aria-label=“Needs you”
    - if `{{r.runs}}`
      - component **StateMark**
    - if `{{r.time}}` “{{r.time}}”
    - “{{r.line}}”
  - component **PhoneTabs**

## Copy

### Template

- “Foundations”
- “Few surfaces, one type family, one color that calls. What you see here is all a board may use; anything else is a mistake or a new token.”
- “Surfaces”
- “The window is the ground, a page is a card on it, and what floats is lighter than the page. Three steps, no more.”
- “surface-card”
- “Cards and lists, no outline, no shadow”
- “surface-grouped”
- “The page behind them”
- “Color”
- “Gray carries the interface. Red calls, and nothing else is red except an error and what destroys something. The accent has no hue of its own: it is the text color, and a fill, a weight or an underline says what is chosen or can be followed.”
- “Type”
- “Size and weight carry the order of things, never color alone. Regular reads, medium names, semibold is the one title.”
- “Shape, depth and space”
- “A corner is the outer corner minus the padding. A control that is pressed is a capsule. Only what floats has a shadow.”
- “Parts”
- “Every screen is made of these. One filled button, options that are all alike, and a mark for whoever does the work.”
- “Buttons”
- “Create worktree”
- “Wait for Android”
- “Later”
- “Remove”
- “Create”
- “State marks”
- “Fields”
- “Menu”
- “Agent”
- “A card that asks”
- “SIGO-13 wrap-up”
- “sigo · MacBook Pro”
- “12m”
- “Mark the Android items as unverified and move on to done?”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “Options”
- “Mark as unverified”
- “Audit terminal shortcuts”
- “1h”
- “Two wrong shortcuts are fixed”
- “Split left, and reopen closed tab. The other 44 already matched the keymap.”
- “Open a pull request”
- “Explain it to me”
- “Needs you”

### Script (default data and state-switched copy)

- “The window and the sidebar”
- “The page or pane in use”
- “The other panes, and trays”
- “Cards that ask, dialogs”
- “What matters”
- “What explains it”
- “What can be ignored”
- “Needs you”
- “An error, or it destroys something”
- “The focus, ticks, a phone button”
- “Working”
- “Done”
- “Idle, a ring”
- “The one filled button”
- “Other buttons and options”
- “The selected row”
- “The edge of a card”
- “Lines added”
- “Lines removed”
- “Appearance”
- “No Tasks yet”
- “New terminal”
- “All four sub-tickets are done, and check passes.”
- “A Task in the list”
- “A card title, a menu row, body text”
- “SIGO-13, a label, 12 minutes ago”
- “pnpm test --run”
- “Add an index?”
- “SIGO-13 wrap-up”
- “All four are done.”
- “Reading src/routes”
- “Dialogs, cards that ask”
- “Pages, panes, menus”
- “Rows and fields”
- “Menu rows, keys, code”
- “Buttons”
- “On the ground”
- “What you act on”
- “Menus and notices”
- “Dialogs”
- “Review MR 769”
- “Audit terminal shortcuts”
- “PR acceptance”
- “Metrics API”
- “Offline”
- “Name”
- “Checkout redesign”
- “Name, with the focus”
- “Branch”
- “This branch exists already. Choose another name.”
- “M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z”
- “Pin”
- “M20 6 9 17l-5-5”
- “Mark as unread”
- “M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 6v6l4 2”
- “Remind in 1 hour”
- “M10.268 21a2 2 0 0 0 3.464 0M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742M2 2l20 20M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05”
- “Mute (push only)”
- “Iris”
- “Add an index to the orders table?”
- “Sentry on-call”
- “Tracing checkout error 8F21”
- “Two wrong shortcuts are fixed”
