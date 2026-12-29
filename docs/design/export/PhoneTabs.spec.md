<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · PhoneTabs phone tabs (PhoneTabs)

- Source: [PhoneTabs.dc.html](../PhoneTabs.dc.html)
- Source hash: `sha256:a213f8bb68b7d681`
- Page title: Component · Phone tabs
- Group: Shared components
- Preview size: 390 × 104
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `tab` | enum | terminals / bots / tasks | "terminals" |
| `tasks` | boolean | true / false | false |
| `terminals` | data | — | — |
| `bots` | data | — | — |
| `side` | boolean | true / false | false |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, tab=terminals / bots / tasks, tasks=true / false, side=false | ios | not-started | 0 |
| platform=android, tab=terminals / bots / tasks, tasks=true / false, side=false | android | not-started | 0 |
| platform=ios, tab=terminals / bots / tasks, tasks=false, side=true | ios | not-started | 0 |

State screenshots (run `pnpm design:render PhoneTabs` into `docs/design/export/PhoneTabs/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, tab=terminals, tasks=true, side=false | dark | `PhoneTabs/platform-ios__tab-terminals__tasks-true__side-false.dark.png` |
| platform=ios, tab=terminals, tasks=true, side=false | light | `PhoneTabs/platform-ios__tab-terminals__tasks-true__side-false.light.png` |
| platform=ios, tab=terminals, tasks=false, side=false | dark | `PhoneTabs/platform-ios__tab-terminals__tasks-false__side-false.dark.png` |
| platform=ios, tab=terminals, tasks=false, side=false | light | `PhoneTabs/platform-ios__tab-terminals__tasks-false__side-false.light.png` |
| platform=ios, tab=bots, tasks=true, side=false | dark | `PhoneTabs/platform-ios__tab-bots__tasks-true__side-false.dark.png` |
| platform=ios, tab=bots, tasks=true, side=false | light | `PhoneTabs/platform-ios__tab-bots__tasks-true__side-false.light.png` |
| platform=ios, tab=bots, tasks=false, side=false | dark | `PhoneTabs/platform-ios__tab-bots__tasks-false__side-false.dark.png` |
| platform=ios, tab=bots, tasks=false, side=false | light | `PhoneTabs/platform-ios__tab-bots__tasks-false__side-false.light.png` |
| platform=ios, tab=tasks, tasks=true, side=false | dark | `PhoneTabs/platform-ios__tab-tasks__tasks-true__side-false.dark.png` |
| platform=ios, tab=tasks, tasks=true, side=false | light | `PhoneTabs/platform-ios__tab-tasks__tasks-true__side-false.light.png` |
| platform=ios, tab=tasks, tasks=false, side=false | dark | `PhoneTabs/platform-ios__tab-tasks__tasks-false__side-false.dark.png` |
| platform=ios, tab=tasks, tasks=false, side=false | light | `PhoneTabs/platform-ios__tab-tasks__tasks-false__side-false.light.png` |
| platform=android, tab=terminals, tasks=true, side=false | dark | `PhoneTabs/platform-android__tab-terminals__tasks-true__side-false.dark.png` |
| platform=android, tab=terminals, tasks=true, side=false | light | `PhoneTabs/platform-android__tab-terminals__tasks-true__side-false.light.png` |
| platform=android, tab=terminals, tasks=false, side=false | dark | `PhoneTabs/platform-android__tab-terminals__tasks-false__side-false.dark.png` |
| platform=android, tab=terminals, tasks=false, side=false | light | `PhoneTabs/platform-android__tab-terminals__tasks-false__side-false.light.png` |
| platform=android, tab=bots, tasks=true, side=false | dark | `PhoneTabs/platform-android__tab-bots__tasks-true__side-false.dark.png` |
| platform=android, tab=bots, tasks=true, side=false | light | `PhoneTabs/platform-android__tab-bots__tasks-true__side-false.light.png` |
| platform=android, tab=bots, tasks=false, side=false | dark | `PhoneTabs/platform-android__tab-bots__tasks-false__side-false.dark.png` |
| platform=android, tab=bots, tasks=false, side=false | light | `PhoneTabs/platform-android__tab-bots__tasks-false__side-false.light.png` |
| platform=android, tab=tasks, tasks=true, side=false | dark | `PhoneTabs/platform-android__tab-tasks__tasks-true__side-false.dark.png` |
| platform=android, tab=tasks, tasks=true, side=false | light | `PhoneTabs/platform-android__tab-tasks__tasks-true__side-false.light.png` |
| platform=android, tab=tasks, tasks=false, side=false | dark | `PhoneTabs/platform-android__tab-tasks__tasks-false__side-false.dark.png` |
| platform=android, tab=tasks, tasks=false, side=false | light | `PhoneTabs/platform-android__tab-tasks__tasks-false__side-false.light.png` |
| platform=ios, tab=terminals, tasks=false, side=true | dark | `PhoneTabs/platform-ios__tab-terminals__tasks-false__side-true.dark.png` |
| platform=ios, tab=terminals, tasks=false, side=true | light | `PhoneTabs/platform-ios__tab-terminals__tasks-false__side-true.light.png` |
| platform=ios, tab=bots, tasks=false, side=true | dark | `PhoneTabs/platform-ios__tab-bots__tasks-false__side-true.dark.png` |
| platform=ios, tab=bots, tasks=false, side=true | light | `PhoneTabs/platform-ios__tab-bots__tasks-false__side-true.light.png` |
| platform=ios, tab=tasks, tasks=false, side=true | dark | `PhoneTabs/platform-ios__tab-tasks__tasks-false__side-true.dark.png` |
| platform=ios, tab=tasks, tasks=false, side=true | light | `PhoneTabs/platform-ios__tab-tasks__tasks-false__side-true.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent-dim`, `--elevation-floating`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fill-badge`, `--fill-selected`, `--line-glass`, `--line-glass-highlight`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-glass`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- nav aria-label=“Main navigation”
  - each `{{tabs}}` as `t`
    - button aria-label=“{{t.label}}” aria-current=“{{t.current}}” type=“button”
      - svg
      - if `{{t.badge}}` “{{t.badge}}”
      - “{{t.text}}”
- if `{{ios}}`
  - button aria-label=“Search” type=“button”
    - svg

## Copy

### Template

- “Main navigation”
- “Search”

### Script (default data and state-switched copy)

- “M9.250 11.900a1.350 1.650 0 1 0 0 3.300a1.350 1.650 0 1 0 0-3.300zM14.750 11.900a1.350 1.650 0 1 0 0 3.300a1.350 1.650 0 1 0 0-3.300z”
- “M12 1.900a1.500 1.500 0 1 0 0 3a1.500 1.500 0 1 0 0-3z”
- “M12 7V4.300M1.600 12.400v2.400M22.400 12.400v2.400”
- “M”
- “M7.200 9.400 9.900 12 7.200 14.600M12.600 14.800H16.600”
- “M8.100 12.300 10.800 15 15.900 9.400”
- “Terminals”
- “Bots”
- “Tasks”
- “M12 3.450a8.550 8.550 0 1 0 0 17.100a8.550 8.550 0 1 0 0-17.100z”
- “M12 2.600a9.400 9.400 0 1 0 0 18.800a9.400 9.400 0 1 0 0-18.800z”
- “need you”
