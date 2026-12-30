<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Tasks (IOSTasks)

- Source: [IOSTasks.dc.html](../IOSTasks.dc.html)
- Source hash: `sha256:b865bccc4e197bf8`
- Page title: iOS · Tasks
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `w` | data | — | — |
| `h` | data | — | — |
| `top` | data | — | — |
| `open` | data | — | — |
| `tabs` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios | ios | partial | 0 |
| platform=android | android | partial | 0 |

State screenshots (run `pnpm design:render IOSTasks` into `docs/design/export/IOSTasks/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios | dark | `IOSTasks/platform-ios.dark.png` |
| platform=ios | light | `IOSTasks/platform-ios.light.png` |
| platform=android | dark | `IOSTasks/platform-android.dark.png` |
| platform=android | light | `IOSTasks/platform-android.light.png` |

## Shared components

- **EmptyArt** (theme={{theme}}, shape=tasks)
- **PhoneTabs** (theme={{theme}}, platform={{platform}}, tab=tasks, terminals=2, bots=1)

## Token

`--elevation-overlay`, `--fg`, `--fg-muted`, `--line-glass`, `--surface-canvas`, `--surface-glass`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header aria-label=“Tasks bar”
  - if `{{phone}}`
    - button aria-label=“Spaces and Settings” type=“button”
      - svg
  - h1
    - button aria-label=“Tasks, Spaces and Settings” type=“button”
      - “Tasks”
      - if `{{wide}}`
        - svg
  - if `{{android}}`
    - button aria-label=“Search” type=“button”
      - svg
- main aria-label=“Tasks”
  - component **EmptyArt**
  - h2 “Tasks are not here yet”
  - p “Open them in Sigo on your computer.”
- if `{{tabs}}`
  - component **PhoneTabs**

## Copy

### Template

- “Tasks bar”
- “Spaces and Settings”
- “Tasks, Spaces and Settings”
- “Tasks”
- “Search”
- “Tasks are not here yet”
- “Open them in Sigo on your computer.”

### Script (default data and state-switched copy)

- “px 0”
- “M4 9h16M4 15.500h10”
- “M4 7h16M4 12h16M4 17h16”
