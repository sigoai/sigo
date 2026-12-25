<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · PhoneTabs phone tabs (PhoneTabs)

- Source: [PhoneTabs.dc.html](../PhoneTabs.dc.html)
- Source hash: `sha256:36d5ba4bdb0ab34e`
- Page title: Component · Phone tabs
- Group: Shared components
- Preview size: 390 × 176
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `tab` | enum | home / bots / spaces | "home" |
| `badge` | data | — | — |
| `handoff` | boolean | true / false | true |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, tab=home / bots / spaces, handoff=true / false | ios | not-started | 0 |
| platform=android, tab=home / bots / spaces, handoff=true / false | android | not-started | 0 |

State screenshots (run `pnpm design:render PhoneTabs` into `docs/design/export/PhoneTabs/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, tab=home, handoff=true | dark | `PhoneTabs/platform-ios__tab-home__handoff-true.dark.png` |
| platform=ios, tab=home, handoff=true | light | `PhoneTabs/platform-ios__tab-home__handoff-true.light.png` |
| platform=ios, tab=home, handoff=false | dark | `PhoneTabs/platform-ios__tab-home__handoff-false.dark.png` |
| platform=ios, tab=home, handoff=false | light | `PhoneTabs/platform-ios__tab-home__handoff-false.light.png` |
| platform=ios, tab=bots, handoff=true | dark | `PhoneTabs/platform-ios__tab-bots__handoff-true.dark.png` |
| platform=ios, tab=bots, handoff=true | light | `PhoneTabs/platform-ios__tab-bots__handoff-true.light.png` |
| platform=ios, tab=bots, handoff=false | dark | `PhoneTabs/platform-ios__tab-bots__handoff-false.dark.png` |
| platform=ios, tab=bots, handoff=false | light | `PhoneTabs/platform-ios__tab-bots__handoff-false.light.png` |
| platform=ios, tab=spaces, handoff=true | dark | `PhoneTabs/platform-ios__tab-spaces__handoff-true.dark.png` |
| platform=ios, tab=spaces, handoff=true | light | `PhoneTabs/platform-ios__tab-spaces__handoff-true.light.png` |
| platform=ios, tab=spaces, handoff=false | dark | `PhoneTabs/platform-ios__tab-spaces__handoff-false.dark.png` |
| platform=ios, tab=spaces, handoff=false | light | `PhoneTabs/platform-ios__tab-spaces__handoff-false.light.png` |
| platform=android, tab=home, handoff=true | dark | `PhoneTabs/platform-android__tab-home__handoff-true.dark.png` |
| platform=android, tab=home, handoff=true | light | `PhoneTabs/platform-android__tab-home__handoff-true.light.png` |
| platform=android, tab=home, handoff=false | dark | `PhoneTabs/platform-android__tab-home__handoff-false.dark.png` |
| platform=android, tab=home, handoff=false | light | `PhoneTabs/platform-android__tab-home__handoff-false.light.png` |
| platform=android, tab=bots, handoff=true | dark | `PhoneTabs/platform-android__tab-bots__handoff-true.dark.png` |
| platform=android, tab=bots, handoff=true | light | `PhoneTabs/platform-android__tab-bots__handoff-true.light.png` |
| platform=android, tab=bots, handoff=false | dark | `PhoneTabs/platform-android__tab-bots__handoff-false.dark.png` |
| platform=android, tab=bots, handoff=false | light | `PhoneTabs/platform-android__tab-bots__handoff-false.light.png` |
| platform=android, tab=spaces, handoff=true | dark | `PhoneTabs/platform-android__tab-spaces__handoff-true.dark.png` |
| platform=android, tab=spaces, handoff=true | light | `PhoneTabs/platform-android__tab-spaces__handoff-true.light.png` |
| platform=android, tab=spaces, handoff=false | dark | `PhoneTabs/platform-android__tab-spaces__handoff-false.dark.png` |
| platform=android, tab=spaces, handoff=false | light | `PhoneTabs/platform-android__tab-spaces__handoff-false.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--elevation-floating`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-on-danger`, `--fill-badge`, `--fill-selected`, `--line-glass`, `--line-glass-highlight`, `--status-attention`, `--surface-card`, `--surface-glass`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{ios}}`
  - button type=“button”
    - svg
    - “Hand something off”
  - nav aria-label=“Main navigation”
    - each `{{tabs}}` as `t`
      - button aria-label=“{{t.label}}” aria-current=“{{t.current}}” type=“button”
        - svg
        - “{{t.text}}”
        - if `{{t.badge}}` “{{t.badge}}”
  - button aria-label=“Search” type=“button”
    - svg
- if `{{android}}`
  - button type=“button”
    - svg
    - “Hand something off”
  - nav aria-label=“Main navigation”
    - each `{{tabs}}` as `t`
      - button aria-label=“{{t.label}}” aria-current=“{{t.current}}” type=“button”
        - svg
        - if `{{t.badge}}` “{{t.badge}}”
        - “{{t.text}}”

## Copy

### Template

- “Hand something off”
- “Main navigation”
- “Search”

### Script (default data and state-switched copy)

- “Home”
- “m3.500 11 8.500-7 8.500 7M5.500 9.500V20h4.500v-6h4v6h4.500V9.500”
- “Bots”
- “M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 1 0 0-17zM12 8h.01M12 12h.01M12 16h.01M8 10h.01M16 10h.01M8 14h.01M16 14h.01”
- “Spaces”
- “M5 10h14a1.500 1.500 0 0 1 1.500 1.500v7A1.500 1.500 0 0 1 19 20H5a1.500 1.500 0 0 1-1.500-1.500v-7A1.500 1.500 0 0 1 5 10zM5.500 7h13M7.500 4h9”
- “need you”
