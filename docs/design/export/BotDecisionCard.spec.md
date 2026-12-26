<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · BotDecisionCard bot decision card (BotDecisionCard)

- Source: [BotDecisionCard.dc.html](../BotDecisionCard.dc.html)
- Source hash: `sha256:6446b7b4e09657c1`
- Page title: Component · Bot decision card
- Group: Shared components
- Preview size: 680 × 1000
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `state` | enum | open / note / notSent / resolved / resolvedElsewhere / stale | "open" |
| `preview` | enum | ready / unavailable | "ready" |
| `focused` | boolean | true / false | false |
| `when` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, state=open, focused=true / false, preview=ready / unavailable | desktop | partial | 0 |
| platform=desk, state=resolved / resolvedElsewhere / stale | desktop | partial | 0 |
| platform=desk, state=note / notSent | desktop | not-started | 0 |
| platform=ios, state=open, preview=ready / unavailable | ios | partial | 0 |
| platform=ios, state=resolved / resolvedElsewhere / stale | ios | partial | 0 |
| platform=ios, state=note / notSent | ios | not-started | 0 |
| platform=android, state=open / note / notSent / resolvedElsewhere | android | not-started | 0 |

State screenshots (run `pnpm design:render BotDecisionCard` into `docs/design/export/BotDecisionCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, state=open, preview=ready, focused=true | dark | `BotDecisionCard/platform-desk__state-open__preview-ready__focused-true.dark.png` |
| platform=desk, state=open, preview=ready, focused=true | light | `BotDecisionCard/platform-desk__state-open__preview-ready__focused-true.light.png` |
| platform=desk, state=open, preview=ready, focused=false | dark | `BotDecisionCard/platform-desk__state-open__preview-ready__focused-false.dark.png` |
| platform=desk, state=open, preview=ready, focused=false | light | `BotDecisionCard/platform-desk__state-open__preview-ready__focused-false.light.png` |
| platform=desk, state=open, preview=unavailable, focused=true | dark | `BotDecisionCard/platform-desk__state-open__preview-unavailable__focused-true.dark.png` |
| platform=desk, state=open, preview=unavailable, focused=true | light | `BotDecisionCard/platform-desk__state-open__preview-unavailable__focused-true.light.png` |
| platform=desk, state=open, preview=unavailable, focused=false | dark | `BotDecisionCard/platform-desk__state-open__preview-unavailable__focused-false.dark.png` |
| platform=desk, state=open, preview=unavailable, focused=false | light | `BotDecisionCard/platform-desk__state-open__preview-unavailable__focused-false.light.png` |
| platform=desk, state=resolved | dark | `BotDecisionCard/platform-desk__state-resolved.dark.png` |
| platform=desk, state=resolved | light | `BotDecisionCard/platform-desk__state-resolved.light.png` |
| platform=desk, state=resolvedElsewhere | dark | `BotDecisionCard/platform-desk__state-resolvedElsewhere.dark.png` |
| platform=desk, state=resolvedElsewhere | light | `BotDecisionCard/platform-desk__state-resolvedElsewhere.light.png` |
| platform=desk, state=stale | dark | `BotDecisionCard/platform-desk__state-stale.dark.png` |
| platform=desk, state=stale | light | `BotDecisionCard/platform-desk__state-stale.light.png` |
| platform=desk, state=note | dark | `BotDecisionCard/platform-desk__state-note.dark.png` |
| platform=desk, state=note | light | `BotDecisionCard/platform-desk__state-note.light.png` |
| platform=desk, state=notSent | dark | `BotDecisionCard/platform-desk__state-notSent.dark.png` |
| platform=desk, state=notSent | light | `BotDecisionCard/platform-desk__state-notSent.light.png` |
| platform=ios, state=open, preview=ready | dark | `BotDecisionCard/platform-ios__state-open__preview-ready.dark.png` |
| platform=ios, state=open, preview=ready | light | `BotDecisionCard/platform-ios__state-open__preview-ready.light.png` |
| platform=ios, state=open, preview=unavailable | dark | `BotDecisionCard/platform-ios__state-open__preview-unavailable.dark.png` |
| platform=ios, state=open, preview=unavailable | light | `BotDecisionCard/platform-ios__state-open__preview-unavailable.light.png` |
| platform=ios, state=resolved | dark | `BotDecisionCard/platform-ios__state-resolved.dark.png` |
| platform=ios, state=resolved | light | `BotDecisionCard/platform-ios__state-resolved.light.png` |
| platform=ios, state=resolvedElsewhere | dark | `BotDecisionCard/platform-ios__state-resolvedElsewhere.dark.png` |
| platform=ios, state=resolvedElsewhere | light | `BotDecisionCard/platform-ios__state-resolvedElsewhere.light.png` |
| platform=ios, state=stale | dark | `BotDecisionCard/platform-ios__state-stale.dark.png` |
| platform=ios, state=stale | light | `BotDecisionCard/platform-ios__state-stale.light.png` |
| platform=ios, state=note | dark | `BotDecisionCard/platform-ios__state-note.dark.png` |
| platform=ios, state=note | light | `BotDecisionCard/platform-ios__state-note.light.png` |
| platform=ios, state=notSent | dark | `BotDecisionCard/platform-ios__state-notSent.dark.png` |
| platform=ios, state=notSent | light | `BotDecisionCard/platform-ios__state-notSent.light.png` |
| platform=android, state=open | dark | `BotDecisionCard/platform-android__state-open.dark.png` |
| platform=android, state=open | light | `BotDecisionCard/platform-android__state-open.light.png` |
| platform=android, state=note | dark | `BotDecisionCard/platform-android__state-note.dark.png` |
| platform=android, state=note | light | `BotDecisionCard/platform-android__state-note.light.png` |
| platform=android, state=notSent | dark | `BotDecisionCard/platform-android__state-notSent.dark.png` |
| platform=android, state=notSent | light | `BotDecisionCard/platform-android__state-notSent.light.png` |
| platform=android, state=resolvedElsewhere | dark | `BotDecisionCard/platform-android__state-resolvedElsewhere.dark.png` |
| platform=android, state=resolvedElsewhere | light | `BotDecisionCard/platform-android__state-resolvedElsewhere.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--elevation-composer`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-focus`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--status-done`, `--surface-card`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{ariaLabel}}”
  - if `{{line}}`
    - button aria-expanded=“false” type=“button”
      - “{{line.result}}”
      - “{{line.title}}”
      - “{{line.note}}”
      - svg
  - if `{{card}}`
    - header
      - “{{card.what}}”
      - “{{card.time}}”
    - h3 “{{card.title}}”
    - p “{{card.about}}”
    - if `{{delivery}}`
      - h4 “What you asked for”
      - ul
        - each `{{delivery.checks}}` as `c`
          - li
            - if `{{c.proven}}`
              - svg role=“img” aria-label=“Checked”
            - if `{{c.open}}`
              - svg role=“img” aria-label=“Not checked”
            - “{{c.text}}”
            - if `{{c.how}}` “{{c.how}}”
            - if `{{c.below}}`
              - button type=“button” “{{c.below}}”
            - if `{{c.note}}` “{{c.note}}”
            - if `{{c.button}}`
              - button type=“button” “{{c.button}}”
      - div role=“group” aria-label=“Pictures”
        - each `{{delivery.shots}}` as `q`
          - button aria-label=“Open {{q.label}}” type=“button”
            - if `{{q.sheet}}`
            - if `{{q.video}}`
              - svg
            - “{{q.label}}”
      - button aria-label=“View changes” type=“button”
        - “6 files”
        - “+142”
        - “−38”
        - “pay-button.tsx, use-pay-click.ts, pay-safari.spec.ts and 3 more”
        - svg
    - if `{{note}}`
      - label
        - “{{note.label}}”
        - textarea “{{note.text}}”
    - if `{{problem}}`
      - p role=“status” “{{problem}}”
    - if `{{effect}}`
      - p “{{effect}}”
    - footer
      - if `{{buttons}}`
        - span role=“group” aria-label=“Actions”
          - each `{{buttons}}` as `b`
            - button type=“button”
              - “{{b.text}}”
              - if `{{b.key}}` “{{b.key}}”
      - if `{{quiet}}`
        - button type=“button” “{{quiet}}”

## Copy

### Template

- “What you asked for”
- “Checked”
- “Not checked”
- “Pictures”
- “Open {{q.label}}”
- “View changes”
- “6 files”
- “+142”
- “−38”
- “pay-button.tsx, use-pay-click.ts, pay-safari.spec.ts and 3 more”
- “Actions”

### Script (default data and state-switched copy)

- “PAY-41 · Fix Safari pay click”
- “The Safari pay click is fixed”
- “Safari held the click back. The button now reacts to the press itself, and to the keyboard.”
- “No longer needed”
- “A newer version is below”
- “Accepted”
- “Answered on”
- “MacBook Pro”
- “Request changes”
- “Cancel”
- “Accept”
- “Request changes…”
- “Meta+Enter”
- “VoiceOver reads the button label and the price”
- “Tested”
- “Open terminal”
- “What should change?”
- “Show the total on the button too, so VoiceOver reads it.”
- “Not sent. The Cloud computer did not reply.”
- “Accept marks PAY-41 as done. It does not merge the pull request.”
- “Nobody has checked this. There is no preview for this change.”
- “Nobody has checked this. Turn on VoiceOver in the preview.”
- “Open preview”
- “The pay window opens within 300 ms in Safari 17”
- “Chrome and Firefox behave as before”
- “Safari”
- “Chrome”
- “Recording, 0:42”
