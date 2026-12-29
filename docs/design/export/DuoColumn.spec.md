<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DuoColumn edge of iPhone Duo (DuoColumn)

- Source: [DuoColumn.dc.html](../DuoColumn.dc.html)
- Source hash: `sha256:4d77a02ab3a7128b`
- Page title: iPad · Home and an agent
- Group: Shared components
- Preview size: 84 × 678
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `page` | enum | terminals / bots / tasks / agent / wide / whole | "terminals" |
| `calm` | boolean | true / false | false |
| `tab` | data | — | — |
| `h` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| page=terminals / bots / tasks / agent / wide / whole, calm=false / true | ios | not-started | 0 |

State screenshots (run `pnpm design:render DuoColumn` into `docs/design/export/DuoColumn/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| page=terminals, calm=false | dark | `DuoColumn/page-terminals__calm-false.dark.png` |
| page=terminals, calm=false | light | `DuoColumn/page-terminals__calm-false.light.png` |
| page=terminals, calm=true | dark | `DuoColumn/page-terminals__calm-true.dark.png` |
| page=terminals, calm=true | light | `DuoColumn/page-terminals__calm-true.light.png` |
| page=bots, calm=false | dark | `DuoColumn/page-bots__calm-false.dark.png` |
| page=bots, calm=false | light | `DuoColumn/page-bots__calm-false.light.png` |
| page=bots, calm=true | dark | `DuoColumn/page-bots__calm-true.dark.png` |
| page=bots, calm=true | light | `DuoColumn/page-bots__calm-true.light.png` |
| page=tasks, calm=false | dark | `DuoColumn/page-tasks__calm-false.dark.png` |
| page=tasks, calm=false | light | `DuoColumn/page-tasks__calm-false.light.png` |
| page=tasks, calm=true | dark | `DuoColumn/page-tasks__calm-true.dark.png` |
| page=tasks, calm=true | light | `DuoColumn/page-tasks__calm-true.light.png` |
| page=agent, calm=false | dark | `DuoColumn/page-agent__calm-false.dark.png` |
| page=agent, calm=false | light | `DuoColumn/page-agent__calm-false.light.png` |
| page=agent, calm=true | dark | `DuoColumn/page-agent__calm-true.dark.png` |
| page=agent, calm=true | light | `DuoColumn/page-agent__calm-true.light.png` |
| page=wide, calm=false | dark | `DuoColumn/page-wide__calm-false.dark.png` |
| page=wide, calm=false | light | `DuoColumn/page-wide__calm-false.light.png` |
| page=wide, calm=true | dark | `DuoColumn/page-wide__calm-true.dark.png` |
| page=wide, calm=true | light | `DuoColumn/page-wide__calm-true.light.png` |
| page=whole, calm=false | dark | `DuoColumn/page-whole__calm-false.dark.png` |
| page=whole, calm=false | light | `DuoColumn/page-whole__calm-false.light.png` |
| page=whole, calm=true | dark | `DuoColumn/page-whole__calm-true.dark.png` |
| page=whole, calm=true | light | `DuoColumn/page-whole__calm-true.light.png` |

## Shared components

- **PhoneTabs** (theme={{theme}}, platform=ios, side=true, tab={{tab}}, terminals={{terminals}}, bots={{bots}})

## Token

`--fg`, `--fill-key-active`, `--status-attention`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- “9:41”
- div role=“group” aria-label=“Page buttons”
  - each `{{buttons}}` as `b`
    - button aria-label=“{{b.label}}” type=“button”
      - svg
      - if `{{b.waits}}`
- if `{{tabs}}`
  - component **PhoneTabs**

## Copy

### Template

- “9:41”
- “Page buttons”

### Script (default data and state-switched copy)

- “More”
- “M5 12h.01M12 12h.01M19 12h.01”
- “M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9.500 5v14”
- “New”
- “M12 5v14M5 12h14”
- “New Bot”
- “Back to Terminals”
- “M15 5l-7 7 7 7”
- “Hide the list”
- “Show the list, 2 more need you”
