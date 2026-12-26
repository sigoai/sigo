<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · A Review opened from Needs you (DeskNeedsYou)

- Source: [DeskNeedsYou.dc.html](../DeskNeedsYou.dc.html)
- Source hash: `sha256:c23a0183fa0d04c1`
- Page title: Desktop · A Review opened from Needs you
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | review / reviewOffline / superseded / changes / failure | "review" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=review / reviewOffline / superseded / changes / failure | desktop | not-started | 0 |
| platform=web, state=review / reviewOffline / superseded / changes / failure | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskNeedsYou` into `docs/design/export/DeskNeedsYou/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=review | dark | `DeskNeedsYou/platform-desktop__state-review.dark.png` |
| platform=desktop, state=review | light | `DeskNeedsYou/platform-desktop__state-review.light.png` |
| platform=desktop, state=reviewOffline | dark | `DeskNeedsYou/platform-desktop__state-reviewOffline.dark.png` |
| platform=desktop, state=reviewOffline | light | `DeskNeedsYou/platform-desktop__state-reviewOffline.light.png` |
| platform=desktop, state=superseded | dark | `DeskNeedsYou/platform-desktop__state-superseded.dark.png` |
| platform=desktop, state=superseded | light | `DeskNeedsYou/platform-desktop__state-superseded.light.png` |
| platform=desktop, state=changes | dark | `DeskNeedsYou/platform-desktop__state-changes.dark.png` |
| platform=desktop, state=changes | light | `DeskNeedsYou/platform-desktop__state-changes.light.png` |
| platform=desktop, state=failure | dark | `DeskNeedsYou/platform-desktop__state-failure.dark.png` |
| platform=desktop, state=failure | light | `DeskNeedsYou/platform-desktop__state-failure.light.png` |
| platform=web, state=review | dark | `DeskNeedsYou/platform-web__state-review.dark.png` |
| platform=web, state=review | light | `DeskNeedsYou/platform-web__state-review.light.png` |
| platform=web, state=reviewOffline | dark | `DeskNeedsYou/platform-web__state-reviewOffline.dark.png` |
| platform=web, state=reviewOffline | light | `DeskNeedsYou/platform-web__state-reviewOffline.light.png` |
| platform=web, state=superseded | dark | `DeskNeedsYou/platform-web__state-superseded.dark.png` |
| platform=web, state=superseded | light | `DeskNeedsYou/platform-web__state-superseded.light.png` |
| platform=web, state=changes | dark | `DeskNeedsYou/platform-web__state-changes.dark.png` |
| platform=web, state=changes | light | `DeskNeedsYou/platform-web__state-changes.light.png` |
| platform=web, state=failure | dark | `DeskNeedsYou/platform-web__state-failure.dark.png` |
| platform=web, state=failure | light | `DeskNeedsYou/platform-web__state-failure.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, inbox={{inbox}})
- **ReviewCard** (theme={{theme}}, platform=desk, place=needsYou, state={{review}}, checks=unverified, focused={{focused}})
- **BotDecisionCard** (theme={{theme}}, platform=desk, place=needsYou, kind=question, cause={{failure}}, state=open, focused=true)

## Token

`--fg`, `--font-sans`, `--radius-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- div role=“dialog” aria-label=“{{label}}”
  - if `{{review}}`
    - component **ReviewCard**
  - if `{{failure}}`
    - component **BotDecisionCard**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Fix Safari pay click”
- “Iris needs you”
- “Review from Iris”
