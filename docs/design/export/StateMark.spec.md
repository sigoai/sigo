<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · StateMark what an agent is doing (StateMark)

- Source: [StateMark.dc.html](../StateMark.dc.html)
- Source hash: `sha256:b54a966e4c274c14`
- Page title: Component · Agent state
- Group: Shared components
- Preview size: 48 × 48
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `state` | enum | needs / working / done / idle | "working" |
| `size` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, state=needs / working / done / idle | desktop | partial | 0 |
| platform=ios, state=needs / working / done / idle | ios | not-started | 0 |
| platform=android, state=needs / working / done / idle | android | not-started | 0 |

State screenshots (run `pnpm design:render StateMark` into `docs/design/export/StateMark/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, state=needs | dark | `StateMark/platform-desk__state-needs.dark.png` |
| platform=desk, state=needs | light | `StateMark/platform-desk__state-needs.light.png` |
| platform=desk, state=working | dark | `StateMark/platform-desk__state-working.dark.png` |
| platform=desk, state=working | light | `StateMark/platform-desk__state-working.light.png` |
| platform=desk, state=done | dark | `StateMark/platform-desk__state-done.dark.png` |
| platform=desk, state=done | light | `StateMark/platform-desk__state-done.light.png` |
| platform=desk, state=idle | dark | `StateMark/platform-desk__state-idle.dark.png` |
| platform=desk, state=idle | light | `StateMark/platform-desk__state-idle.light.png` |
| platform=ios, state=needs | dark | `StateMark/platform-ios__state-needs.dark.png` |
| platform=ios, state=needs | light | `StateMark/platform-ios__state-needs.light.png` |
| platform=ios, state=working | dark | `StateMark/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `StateMark/platform-ios__state-working.light.png` |
| platform=ios, state=done | dark | `StateMark/platform-ios__state-done.dark.png` |
| platform=ios, state=done | light | `StateMark/platform-ios__state-done.light.png` |
| platform=ios, state=idle | dark | `StateMark/platform-ios__state-idle.dark.png` |
| platform=ios, state=idle | light | `StateMark/platform-ios__state-idle.light.png` |
| platform=android, state=needs | dark | `StateMark/platform-android__state-needs.dark.png` |
| platform=android, state=needs | light | `StateMark/platform-android__state-needs.light.png` |
| platform=android, state=working | dark | `StateMark/platform-android__state-working.dark.png` |
| platform=android, state=working | light | `StateMark/platform-android__state-working.light.png` |
| platform=android, state=done | dark | `StateMark/platform-android__state-done.dark.png` |
| platform=android, state=done | light | `StateMark/platform-android__state-done.light.png` |
| platform=android, state=idle | dark | `StateMark/platform-android__state-idle.dark.png` |
| platform=android, state=idle | light | `StateMark/platform-android__state-idle.light.png` |

## Shared components

Does not reference shared components.

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- span role=“img” aria-label=“{{name}}”
  - svg

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “M”
- “0Z”
- “state-dot state-run”
- “Needs you”
- “Working”
- “Done”
- “Idle”
- “var(”
