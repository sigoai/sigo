<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatLimits agent limits (ChatLimits)

- Source: [ChatLimits.dc.html](../ChatLimits.dc.html)
- Source hash: `sha256:78597e1c42733f5f`
- Page title: Component · Chat limits
- Group: Shared components
- Preview size: 360 × 380
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `platform` | enum | desk / ios / android | "desk" |
| `theme` | enum | dark / light | "dark" |
| `reading` | enum | normal / near / used / credits / startedAgain / old / groups | "normal" |
| `closed` | data | — | — |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, reading=normal / near / used / credits / startedAgain / old / groups | desktop | partial | 0 |
| platform=ios, reading=normal / near / used / credits / startedAgain / old / groups | ios | partial | 0 |
| platform=android, reading=normal / near / used / credits / startedAgain / old / groups | android | not-started | 0 |

State screenshots (run `pnpm design:render ChatLimits` into `docs/design/export/ChatLimits/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, reading=normal | dark | `ChatLimits/platform-desk__reading-normal.dark.png` |
| platform=desk, reading=normal | light | `ChatLimits/platform-desk__reading-normal.light.png` |
| platform=desk, reading=near | dark | `ChatLimits/platform-desk__reading-near.dark.png` |
| platform=desk, reading=near | light | `ChatLimits/platform-desk__reading-near.light.png` |
| platform=desk, reading=used | dark | `ChatLimits/platform-desk__reading-used.dark.png` |
| platform=desk, reading=used | light | `ChatLimits/platform-desk__reading-used.light.png` |
| platform=desk, reading=credits | dark | `ChatLimits/platform-desk__reading-credits.dark.png` |
| platform=desk, reading=credits | light | `ChatLimits/platform-desk__reading-credits.light.png` |
| platform=desk, reading=startedAgain | dark | `ChatLimits/platform-desk__reading-startedAgain.dark.png` |
| platform=desk, reading=startedAgain | light | `ChatLimits/platform-desk__reading-startedAgain.light.png` |
| platform=desk, reading=old | dark | `ChatLimits/platform-desk__reading-old.dark.png` |
| platform=desk, reading=old | light | `ChatLimits/platform-desk__reading-old.light.png` |
| platform=desk, reading=groups | dark | `ChatLimits/platform-desk__reading-groups.dark.png` |
| platform=desk, reading=groups | light | `ChatLimits/platform-desk__reading-groups.light.png` |
| platform=ios, reading=normal | dark | `ChatLimits/platform-ios__reading-normal.dark.png` |
| platform=ios, reading=normal | light | `ChatLimits/platform-ios__reading-normal.light.png` |
| platform=ios, reading=near | dark | `ChatLimits/platform-ios__reading-near.dark.png` |
| platform=ios, reading=near | light | `ChatLimits/platform-ios__reading-near.light.png` |
| platform=ios, reading=used | dark | `ChatLimits/platform-ios__reading-used.dark.png` |
| platform=ios, reading=used | light | `ChatLimits/platform-ios__reading-used.light.png` |
| platform=ios, reading=credits | dark | `ChatLimits/platform-ios__reading-credits.dark.png` |
| platform=ios, reading=credits | light | `ChatLimits/platform-ios__reading-credits.light.png` |
| platform=ios, reading=startedAgain | dark | `ChatLimits/platform-ios__reading-startedAgain.dark.png` |
| platform=ios, reading=startedAgain | light | `ChatLimits/platform-ios__reading-startedAgain.light.png` |
| platform=ios, reading=old | dark | `ChatLimits/platform-ios__reading-old.dark.png` |
| platform=ios, reading=old | light | `ChatLimits/platform-ios__reading-old.light.png` |
| platform=ios, reading=groups | dark | `ChatLimits/platform-ios__reading-groups.dark.png` |
| platform=ios, reading=groups | light | `ChatLimits/platform-ios__reading-groups.light.png` |
| platform=android, reading=normal | dark | `ChatLimits/platform-android__reading-normal.dark.png` |
| platform=android, reading=normal | light | `ChatLimits/platform-android__reading-normal.light.png` |
| platform=android, reading=near | dark | `ChatLimits/platform-android__reading-near.dark.png` |
| platform=android, reading=near | light | `ChatLimits/platform-android__reading-near.light.png` |
| platform=android, reading=used | dark | `ChatLimits/platform-android__reading-used.dark.png` |
| platform=android, reading=used | light | `ChatLimits/platform-android__reading-used.light.png` |
| platform=android, reading=credits | dark | `ChatLimits/platform-android__reading-credits.dark.png` |
| platform=android, reading=credits | light | `ChatLimits/platform-android__reading-credits.light.png` |
| platform=android, reading=startedAgain | dark | `ChatLimits/platform-android__reading-startedAgain.dark.png` |
| platform=android, reading=startedAgain | light | `ChatLimits/platform-android__reading-startedAgain.light.png` |
| platform=android, reading=old | dark | `ChatLimits/platform-android__reading-old.dark.png` |
| platform=android, reading=old | light | `ChatLimits/platform-android__reading-old.light.png` |
| platform=android, reading=groups | dark | `ChatLimits/platform-android__reading-groups.dark.png` |
| platform=android, reading=groups | light | `ChatLimits/platform-android__reading-groups.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-subtle`, `--fill-hover`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--surface-modal`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{desk}}`
  - button aria-label=“{{name}}” aria-expanded=“{{opened}}” type=“button”
    - “{{words}}”
    - svg
- if `{{open}}`
  - div role=“{{role}}” aria-label=“Limits”
    - “Limits”
    - “{{updated}}”
    - each `{{groups}}` as `g`
      - if `{{g.name}}` “{{g.name}}”
      - each `{{g.windows}}` as `w`
        - “{{w.name}}”
        - “{{w.line}}”
        - “{{w.used}}”
    - if `{{foot}}`
      - p “{{foot}}”

## Copy

### Template

- “Limits”

### Script (default data and state-switched copy)

- “resets at 15:40”
- “resets Monday, 9:00”
- “This week”
- “now on paid credits”
- “reset at 9:40, no number yet”
- “reset since, no number yet”
- “Gemini models”
- “Claude and GPT models”
- “Updated yesterday, 18:20”
- “Updated today, 9:12”
- “Updated 2 min ago”
- “This week is used up”
- “This Claude Code was started outside Sigo, so it does not report its limits here.”
