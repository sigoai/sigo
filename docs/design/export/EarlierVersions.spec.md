<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · EarlierVersions versions of a text (EarlierVersions)

- Source: [EarlierVersions.dc.html](../EarlierVersions.dc.html)
- Source hash: `sha256:ce430161a645755c`
- Page title: Component · EarlierVersions versions of a text
- Group: Shared components
- Preview size: 336 × 620
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | chosen / open / name / rename / name-now / name-failed / first / loading / slow / more / more-failed / failed / offline / update / guest / restored | "chosen" |
| `of` | data | — | — |
| `placed` | data | — | — |
| `over` | data | — | — |
| `wide` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=chosen / open / name / rename / name-now / name-failed / first / loading / slow / more / more-failed / failed / offline / update / guest / restored, platform=desktop | desktop | partial | 1 |
| state=chosen / open / name / rename / name-now / name-failed / first / loading / slow / more / more-failed / failed / offline / update / guest / restored, platform=web | web | partial | 1 |

State screenshots (run `pnpm design:render EarlierVersions` into `docs/design/export/EarlierVersions/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=chosen | dark | `EarlierVersions/platform-desktop__state-chosen.dark.png` |
| platform=desktop, state=chosen | light | `EarlierVersions/platform-desktop__state-chosen.light.png` |
| platform=desktop, state=open | dark | `EarlierVersions/platform-desktop__state-open.dark.png` |
| platform=desktop, state=open | light | `EarlierVersions/platform-desktop__state-open.light.png` |
| platform=desktop, state=name | dark | `EarlierVersions/platform-desktop__state-name.dark.png` |
| platform=desktop, state=name | light | `EarlierVersions/platform-desktop__state-name.light.png` |
| platform=desktop, state=rename | dark | `EarlierVersions/platform-desktop__state-rename.dark.png` |
| platform=desktop, state=rename | light | `EarlierVersions/platform-desktop__state-rename.light.png` |
| platform=desktop, state=name-now | dark | `EarlierVersions/platform-desktop__state-name-now.dark.png` |
| platform=desktop, state=name-now | light | `EarlierVersions/platform-desktop__state-name-now.light.png` |
| platform=desktop, state=name-failed | dark | `EarlierVersions/platform-desktop__state-name-failed.dark.png` |
| platform=desktop, state=name-failed | light | `EarlierVersions/platform-desktop__state-name-failed.light.png` |
| platform=desktop, state=first | dark | `EarlierVersions/platform-desktop__state-first.dark.png` |
| platform=desktop, state=first | light | `EarlierVersions/platform-desktop__state-first.light.png` |
| platform=desktop, state=loading | dark | `EarlierVersions/platform-desktop__state-loading.dark.png` |
| platform=desktop, state=loading | light | `EarlierVersions/platform-desktop__state-loading.light.png` |
| platform=desktop, state=slow | dark | `EarlierVersions/platform-desktop__state-slow.dark.png` |
| platform=desktop, state=slow | light | `EarlierVersions/platform-desktop__state-slow.light.png` |
| platform=desktop, state=more | dark | `EarlierVersions/platform-desktop__state-more.dark.png` |
| platform=desktop, state=more | light | `EarlierVersions/platform-desktop__state-more.light.png` |
| platform=desktop, state=more-failed | dark | `EarlierVersions/platform-desktop__state-more-failed.dark.png` |
| platform=desktop, state=more-failed | light | `EarlierVersions/platform-desktop__state-more-failed.light.png` |
| platform=desktop, state=failed | dark | `EarlierVersions/platform-desktop__state-failed.dark.png` |
| platform=desktop, state=failed | light | `EarlierVersions/platform-desktop__state-failed.light.png` |
| platform=desktop, state=offline | dark | `EarlierVersions/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `EarlierVersions/platform-desktop__state-offline.light.png` |
| platform=desktop, state=update | dark | `EarlierVersions/platform-desktop__state-update.dark.png` |
| platform=desktop, state=update | light | `EarlierVersions/platform-desktop__state-update.light.png` |
| platform=desktop, state=guest | dark | `EarlierVersions/platform-desktop__state-guest.dark.png` |
| platform=desktop, state=guest | light | `EarlierVersions/platform-desktop__state-guest.light.png` |
| platform=desktop, state=restored | dark | `EarlierVersions/platform-desktop__state-restored.dark.png` |
| platform=desktop, state=restored | light | `EarlierVersions/platform-desktop__state-restored.light.png` |
| platform=web, state=chosen | dark | `EarlierVersions/platform-web__state-chosen.dark.png` |
| platform=web, state=chosen | light | `EarlierVersions/platform-web__state-chosen.light.png` |
| platform=web, state=open | dark | `EarlierVersions/platform-web__state-open.dark.png` |
| platform=web, state=open | light | `EarlierVersions/platform-web__state-open.light.png` |
| platform=web, state=name | dark | `EarlierVersions/platform-web__state-name.dark.png` |
| platform=web, state=name | light | `EarlierVersions/platform-web__state-name.light.png` |
| platform=web, state=rename | dark | `EarlierVersions/platform-web__state-rename.dark.png` |
| platform=web, state=rename | light | `EarlierVersions/platform-web__state-rename.light.png` |
| platform=web, state=name-now | dark | `EarlierVersions/platform-web__state-name-now.dark.png` |
| platform=web, state=name-now | light | `EarlierVersions/platform-web__state-name-now.light.png` |
| platform=web, state=name-failed | dark | `EarlierVersions/platform-web__state-name-failed.dark.png` |
| platform=web, state=name-failed | light | `EarlierVersions/platform-web__state-name-failed.light.png` |
| platform=web, state=first | dark | `EarlierVersions/platform-web__state-first.dark.png` |
| platform=web, state=first | light | `EarlierVersions/platform-web__state-first.light.png` |
| platform=web, state=loading | dark | `EarlierVersions/platform-web__state-loading.dark.png` |
| platform=web, state=loading | light | `EarlierVersions/platform-web__state-loading.light.png` |
| platform=web, state=slow | dark | `EarlierVersions/platform-web__state-slow.dark.png` |
| platform=web, state=slow | light | `EarlierVersions/platform-web__state-slow.light.png` |
| platform=web, state=more | dark | `EarlierVersions/platform-web__state-more.dark.png` |
| platform=web, state=more | light | `EarlierVersions/platform-web__state-more.light.png` |
| platform=web, state=more-failed | dark | `EarlierVersions/platform-web__state-more-failed.dark.png` |
| platform=web, state=more-failed | light | `EarlierVersions/platform-web__state-more-failed.light.png` |
| platform=web, state=failed | dark | `EarlierVersions/platform-web__state-failed.dark.png` |
| platform=web, state=failed | light | `EarlierVersions/platform-web__state-failed.light.png` |
| platform=web, state=offline | dark | `EarlierVersions/platform-web__state-offline.dark.png` |
| platform=web, state=offline | light | `EarlierVersions/platform-web__state-offline.light.png` |
| platform=web, state=update | dark | `EarlierVersions/platform-web__state-update.dark.png` |
| platform=web, state=update | light | `EarlierVersions/platform-web__state-update.light.png` |
| platform=web, state=guest | dark | `EarlierVersions/platform-web__state-guest.dark.png` |
| platform=web, state=guest | light | `EarlierVersions/platform-web__state-guest.light.png` |
| platform=web, state=restored | dark | `EarlierVersions/platform-web__state-restored.dark.png` |
| platform=web, state=restored | light | `EarlierVersions/platform-web__state-restored.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-regular`, `--fill-selected`, `--font-sans`, `--line-focus`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-float`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- aside aria-label=“Earlier versions”
  - h2
    - “Earlier versions”
    - button aria-label=“Close” type=“button” title=“Close (Esc)”
      - svg
  - if `{{rows}}`
    - ul aria-label=“Versions, newest first”
      - each `{{rows}}` as `v`
        - li
          - if `{{v.shown}}`
            - button aria-label=“{{v.aria}}” aria-pressed=“{{v.on}}” type=“button” title=“{{v.tip}}”
              - “{{v.name}}”
              - “{{v.by}}”
          - if `{{v.edit}}`
            - div role=“textbox” aria-label=“Name of this version”
              - “{{v.edit.text}}”
              - “{{v.edit.placeholder}}”
            - p role=“{{v.edit.role}}” “{{v.edit.hint}}”
          - if `{{v.pen}}`
            - button aria-label=“{{v.pen}}” type=“button” title=“{{v.pen}}”
              - svg
  - if `{{bars}}`
    - div role=“status” aria-label=“{{barsLabel}}”
      - each `{{bars}}` as `k`
  - if `{{note}}`
    - div role=“{{note.role}}”
      - if `{{note.title}}`
        - p “{{note.title}}”
      - p “{{note.text}}”
      - if `{{note.button}}`
        - button type=“button” “{{note.button}}”

## Copy

### Template

- “Earlier versions”
- “Close”
- “Close (Esc)”
- “Versions, newest first”
- “Name of this version”

### Script (default data and state-switched copy)

- “Now”
- “Mei, 5m”
- “Changed four parts”
- “Mei and Leen, 2h”
- “Restored from Dec 19, 16:20”
- “Leen, 1d”
- “Before the Safari 17 release”
- “Added one part, edited two”
- “Mei, Leen and 2 others, Dec 19”
- “Mei, Leen, Ana and Ken”
- “Edited the title”
- “Noor (Former member), Dec 4”
- “Versions start here”
- “zio-314, Dec 2”
- “zio-314, 1d”
- “Edited one part”
- “Changed three parts”
- “Leen, Dec 21”
- “As support reported it”
- “Mei, Dec 20”
- “Mei, Dec 19”
- “zio-314, Dec 18”
- “Added one part”
- “Edited two parts”
- “Mei, Dec 14”
- “Before the ledger moved”
- “Leen, Dec 9”
- “zio-314, Nov 28”
- “zio-314, now”
- “Restored from 7:41”
- “Restored from Dec 21, 15:05”
- “Before the new checkout”
- “Before the Safari 17.2 release”
- “Checked with support”
- “↵ saves, empty removes the name”
- “Not saved. ↵ tries again.”
- “↵ saves, Esc cancels”
- “Rename this version”
- “Name this version”
- “this Document”
- “the description”
- “the brief”
- “What”
- “was before appears here after a change.”
- “This takes longer than usual”
- “Your text is safe. You can go on writing.”
- “Retry”
- “Earlier versions did not load”
- “Sigo could not reach the service. Check your connection.”
- “Older versions did not load”
- “Earlier versions need a connection”
- “They appear by themselves when you are online again.”
- “Update Sigo to see earlier versions”
- “This version of Sigo can no longer open them. Your text is safe.”
- “Reload”
- “Update”
- “Loading older versions”
- “Loading earlier versions”
