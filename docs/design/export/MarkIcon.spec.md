<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · MarkIcon who does the work (MarkIcon)

- Source: [MarkIcon.dc.html](../MarkIcon.dc.html)
- Source hash: `sha256:24c65b3007fb775f`
- Page title: Component · Mark icon
- Group: Shared components
- Preview size: 48 × 48
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "ios" |
| `who` | enum | claude / codex / opencode / agy / pi / shell / iris / sentry / acceptance / nova / person | "claude" |
| `state` | enum | idle / working | "idle" |
| `quiet` | boolean | true / false | false |
| `row` | data | — | — |
| `size` | data | — | — |
| `letter` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, who=claude / codex / opencode / agy / pi / shell / iris / sentry / acceptance / nova / person, state=idle / working, quiet=true / false | desktop | not-started | 0 |
| platform=ios, who=claude / codex / opencode / agy / pi / shell / iris / sentry / acceptance / nova / person, state=idle / working, quiet=true / false | ios | not-started | 0 |
| platform=android, who=claude / codex / opencode / agy / pi / shell / iris / sentry / acceptance / nova / person, state=idle / working, quiet=true / false | android | not-started | 0 |

State screenshots (run `pnpm design:render MarkIcon` into `docs/design/export/MarkIcon/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, who=claude, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-claude__state-idle__quiet-true.dark.png` |
| platform=desk, who=claude, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-claude__state-idle__quiet-true.light.png` |
| platform=desk, who=claude, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-claude__state-idle__quiet-false.dark.png` |
| platform=desk, who=claude, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-claude__state-idle__quiet-false.light.png` |
| platform=desk, who=claude, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-claude__state-working__quiet-true.dark.png` |
| platform=desk, who=claude, state=working, quiet=true | light | `MarkIcon/platform-desk__who-claude__state-working__quiet-true.light.png` |
| platform=desk, who=claude, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-claude__state-working__quiet-false.dark.png` |
| platform=desk, who=claude, state=working, quiet=false | light | `MarkIcon/platform-desk__who-claude__state-working__quiet-false.light.png` |
| platform=desk, who=codex, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-codex__state-idle__quiet-true.dark.png` |
| platform=desk, who=codex, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-codex__state-idle__quiet-true.light.png` |
| platform=desk, who=codex, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-codex__state-idle__quiet-false.dark.png` |
| platform=desk, who=codex, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-codex__state-idle__quiet-false.light.png` |
| platform=desk, who=codex, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-codex__state-working__quiet-true.dark.png` |
| platform=desk, who=codex, state=working, quiet=true | light | `MarkIcon/platform-desk__who-codex__state-working__quiet-true.light.png` |
| platform=desk, who=codex, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-codex__state-working__quiet-false.dark.png` |
| platform=desk, who=codex, state=working, quiet=false | light | `MarkIcon/platform-desk__who-codex__state-working__quiet-false.light.png` |
| platform=desk, who=opencode, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-opencode__state-idle__quiet-true.dark.png` |
| platform=desk, who=opencode, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-opencode__state-idle__quiet-true.light.png` |
| platform=desk, who=opencode, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-opencode__state-idle__quiet-false.dark.png` |
| platform=desk, who=opencode, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-opencode__state-idle__quiet-false.light.png` |
| platform=desk, who=opencode, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-opencode__state-working__quiet-true.dark.png` |
| platform=desk, who=opencode, state=working, quiet=true | light | `MarkIcon/platform-desk__who-opencode__state-working__quiet-true.light.png` |
| platform=desk, who=opencode, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-opencode__state-working__quiet-false.dark.png` |
| platform=desk, who=opencode, state=working, quiet=false | light | `MarkIcon/platform-desk__who-opencode__state-working__quiet-false.light.png` |
| platform=desk, who=agy, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-agy__state-idle__quiet-true.dark.png` |
| platform=desk, who=agy, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-agy__state-idle__quiet-true.light.png` |
| platform=desk, who=agy, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-agy__state-idle__quiet-false.dark.png` |
| platform=desk, who=agy, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-agy__state-idle__quiet-false.light.png` |
| platform=desk, who=agy, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-agy__state-working__quiet-true.dark.png` |
| platform=desk, who=agy, state=working, quiet=true | light | `MarkIcon/platform-desk__who-agy__state-working__quiet-true.light.png` |
| platform=desk, who=agy, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-agy__state-working__quiet-false.dark.png` |
| platform=desk, who=agy, state=working, quiet=false | light | `MarkIcon/platform-desk__who-agy__state-working__quiet-false.light.png` |
| platform=desk, who=pi, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-pi__state-idle__quiet-true.dark.png` |
| platform=desk, who=pi, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-pi__state-idle__quiet-true.light.png` |
| platform=desk, who=pi, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-pi__state-idle__quiet-false.dark.png` |
| platform=desk, who=pi, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-pi__state-idle__quiet-false.light.png` |
| platform=desk, who=pi, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-pi__state-working__quiet-true.dark.png` |
| platform=desk, who=pi, state=working, quiet=true | light | `MarkIcon/platform-desk__who-pi__state-working__quiet-true.light.png` |
| platform=desk, who=pi, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-pi__state-working__quiet-false.dark.png` |
| platform=desk, who=pi, state=working, quiet=false | light | `MarkIcon/platform-desk__who-pi__state-working__quiet-false.light.png` |
| platform=desk, who=shell, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-shell__state-idle__quiet-true.dark.png` |
| platform=desk, who=shell, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-shell__state-idle__quiet-true.light.png` |
| platform=desk, who=shell, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-shell__state-idle__quiet-false.dark.png` |
| platform=desk, who=shell, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-shell__state-idle__quiet-false.light.png` |
| platform=desk, who=shell, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-shell__state-working__quiet-true.dark.png` |
| platform=desk, who=shell, state=working, quiet=true | light | `MarkIcon/platform-desk__who-shell__state-working__quiet-true.light.png` |
| platform=desk, who=shell, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-shell__state-working__quiet-false.dark.png` |
| platform=desk, who=shell, state=working, quiet=false | light | `MarkIcon/platform-desk__who-shell__state-working__quiet-false.light.png` |
| platform=desk, who=iris, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-iris__state-idle__quiet-true.dark.png` |
| platform=desk, who=iris, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-iris__state-idle__quiet-true.light.png` |
| platform=desk, who=iris, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-iris__state-idle__quiet-false.dark.png` |
| platform=desk, who=iris, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-iris__state-idle__quiet-false.light.png` |
| platform=desk, who=iris, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-iris__state-working__quiet-true.dark.png` |
| platform=desk, who=iris, state=working, quiet=true | light | `MarkIcon/platform-desk__who-iris__state-working__quiet-true.light.png` |
| platform=desk, who=iris, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-iris__state-working__quiet-false.dark.png` |
| platform=desk, who=iris, state=working, quiet=false | light | `MarkIcon/platform-desk__who-iris__state-working__quiet-false.light.png` |
| platform=desk, who=sentry, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-sentry__state-idle__quiet-true.dark.png` |
| platform=desk, who=sentry, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-sentry__state-idle__quiet-true.light.png` |
| platform=desk, who=sentry, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-sentry__state-idle__quiet-false.dark.png` |
| platform=desk, who=sentry, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-sentry__state-idle__quiet-false.light.png` |
| platform=desk, who=sentry, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-sentry__state-working__quiet-true.dark.png` |
| platform=desk, who=sentry, state=working, quiet=true | light | `MarkIcon/platform-desk__who-sentry__state-working__quiet-true.light.png` |
| platform=desk, who=sentry, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-sentry__state-working__quiet-false.dark.png` |
| platform=desk, who=sentry, state=working, quiet=false | light | `MarkIcon/platform-desk__who-sentry__state-working__quiet-false.light.png` |
| platform=desk, who=acceptance, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-acceptance__state-idle__quiet-true.dark.png` |
| platform=desk, who=acceptance, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-acceptance__state-idle__quiet-true.light.png` |
| platform=desk, who=acceptance, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-acceptance__state-idle__quiet-false.dark.png` |
| platform=desk, who=acceptance, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-acceptance__state-idle__quiet-false.light.png` |
| platform=desk, who=acceptance, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-acceptance__state-working__quiet-true.dark.png` |
| platform=desk, who=acceptance, state=working, quiet=true | light | `MarkIcon/platform-desk__who-acceptance__state-working__quiet-true.light.png` |
| platform=desk, who=acceptance, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-acceptance__state-working__quiet-false.dark.png` |
| platform=desk, who=acceptance, state=working, quiet=false | light | `MarkIcon/platform-desk__who-acceptance__state-working__quiet-false.light.png` |
| platform=desk, who=nova, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-nova__state-idle__quiet-true.dark.png` |
| platform=desk, who=nova, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-nova__state-idle__quiet-true.light.png` |
| platform=desk, who=nova, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-nova__state-idle__quiet-false.dark.png` |
| platform=desk, who=nova, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-nova__state-idle__quiet-false.light.png` |
| platform=desk, who=nova, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-nova__state-working__quiet-true.dark.png` |
| platform=desk, who=nova, state=working, quiet=true | light | `MarkIcon/platform-desk__who-nova__state-working__quiet-true.light.png` |
| platform=desk, who=nova, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-nova__state-working__quiet-false.dark.png` |
| platform=desk, who=nova, state=working, quiet=false | light | `MarkIcon/platform-desk__who-nova__state-working__quiet-false.light.png` |
| platform=desk, who=person, state=idle, quiet=true | dark | `MarkIcon/platform-desk__who-person__state-idle__quiet-true.dark.png` |
| platform=desk, who=person, state=idle, quiet=true | light | `MarkIcon/platform-desk__who-person__state-idle__quiet-true.light.png` |
| platform=desk, who=person, state=idle, quiet=false | dark | `MarkIcon/platform-desk__who-person__state-idle__quiet-false.dark.png` |
| platform=desk, who=person, state=idle, quiet=false | light | `MarkIcon/platform-desk__who-person__state-idle__quiet-false.light.png` |
| platform=desk, who=person, state=working, quiet=true | dark | `MarkIcon/platform-desk__who-person__state-working__quiet-true.dark.png` |
| platform=desk, who=person, state=working, quiet=true | light | `MarkIcon/platform-desk__who-person__state-working__quiet-true.light.png` |
| platform=desk, who=person, state=working, quiet=false | dark | `MarkIcon/platform-desk__who-person__state-working__quiet-false.dark.png` |
| platform=desk, who=person, state=working, quiet=false | light | `MarkIcon/platform-desk__who-person__state-working__quiet-false.light.png` |
| platform=ios, who=claude, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-claude__state-idle__quiet-true.dark.png` |
| platform=ios, who=claude, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-claude__state-idle__quiet-true.light.png` |
| platform=ios, who=claude, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-claude__state-idle__quiet-false.dark.png` |
| platform=ios, who=claude, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-claude__state-idle__quiet-false.light.png` |
| platform=ios, who=claude, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-claude__state-working__quiet-true.dark.png` |
| platform=ios, who=claude, state=working, quiet=true | light | `MarkIcon/platform-ios__who-claude__state-working__quiet-true.light.png` |
| platform=ios, who=claude, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-claude__state-working__quiet-false.dark.png` |
| platform=ios, who=claude, state=working, quiet=false | light | `MarkIcon/platform-ios__who-claude__state-working__quiet-false.light.png` |
| platform=ios, who=codex, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-codex__state-idle__quiet-true.dark.png` |
| platform=ios, who=codex, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-codex__state-idle__quiet-true.light.png` |
| platform=ios, who=codex, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-codex__state-idle__quiet-false.dark.png` |
| platform=ios, who=codex, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-codex__state-idle__quiet-false.light.png` |
| platform=ios, who=codex, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-codex__state-working__quiet-true.dark.png` |
| platform=ios, who=codex, state=working, quiet=true | light | `MarkIcon/platform-ios__who-codex__state-working__quiet-true.light.png` |
| platform=ios, who=codex, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-codex__state-working__quiet-false.dark.png` |
| platform=ios, who=codex, state=working, quiet=false | light | `MarkIcon/platform-ios__who-codex__state-working__quiet-false.light.png` |
| platform=ios, who=opencode, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-opencode__state-idle__quiet-true.dark.png` |
| platform=ios, who=opencode, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-opencode__state-idle__quiet-true.light.png` |
| platform=ios, who=opencode, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-opencode__state-idle__quiet-false.dark.png` |
| platform=ios, who=opencode, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-opencode__state-idle__quiet-false.light.png` |
| platform=ios, who=opencode, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-opencode__state-working__quiet-true.dark.png` |
| platform=ios, who=opencode, state=working, quiet=true | light | `MarkIcon/platform-ios__who-opencode__state-working__quiet-true.light.png` |
| platform=ios, who=opencode, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-opencode__state-working__quiet-false.dark.png` |
| platform=ios, who=opencode, state=working, quiet=false | light | `MarkIcon/platform-ios__who-opencode__state-working__quiet-false.light.png` |
| platform=ios, who=agy, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-agy__state-idle__quiet-true.dark.png` |
| platform=ios, who=agy, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-agy__state-idle__quiet-true.light.png` |
| platform=ios, who=agy, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-agy__state-idle__quiet-false.dark.png` |
| platform=ios, who=agy, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-agy__state-idle__quiet-false.light.png` |
| platform=ios, who=agy, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-agy__state-working__quiet-true.dark.png` |
| platform=ios, who=agy, state=working, quiet=true | light | `MarkIcon/platform-ios__who-agy__state-working__quiet-true.light.png` |
| platform=ios, who=agy, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-agy__state-working__quiet-false.dark.png` |
| platform=ios, who=agy, state=working, quiet=false | light | `MarkIcon/platform-ios__who-agy__state-working__quiet-false.light.png` |
| platform=ios, who=pi, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-pi__state-idle__quiet-true.dark.png` |
| platform=ios, who=pi, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-pi__state-idle__quiet-true.light.png` |
| platform=ios, who=pi, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-pi__state-idle__quiet-false.dark.png` |
| platform=ios, who=pi, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-pi__state-idle__quiet-false.light.png` |
| platform=ios, who=pi, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-pi__state-working__quiet-true.dark.png` |
| platform=ios, who=pi, state=working, quiet=true | light | `MarkIcon/platform-ios__who-pi__state-working__quiet-true.light.png` |
| platform=ios, who=pi, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-pi__state-working__quiet-false.dark.png` |
| platform=ios, who=pi, state=working, quiet=false | light | `MarkIcon/platform-ios__who-pi__state-working__quiet-false.light.png` |
| platform=ios, who=shell, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-shell__state-idle__quiet-true.dark.png` |
| platform=ios, who=shell, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-shell__state-idle__quiet-true.light.png` |
| platform=ios, who=shell, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-shell__state-idle__quiet-false.dark.png` |
| platform=ios, who=shell, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-shell__state-idle__quiet-false.light.png` |
| platform=ios, who=shell, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-shell__state-working__quiet-true.dark.png` |
| platform=ios, who=shell, state=working, quiet=true | light | `MarkIcon/platform-ios__who-shell__state-working__quiet-true.light.png` |
| platform=ios, who=shell, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-shell__state-working__quiet-false.dark.png` |
| platform=ios, who=shell, state=working, quiet=false | light | `MarkIcon/platform-ios__who-shell__state-working__quiet-false.light.png` |
| platform=ios, who=iris, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-iris__state-idle__quiet-true.dark.png` |
| platform=ios, who=iris, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-iris__state-idle__quiet-true.light.png` |
| platform=ios, who=iris, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-iris__state-idle__quiet-false.dark.png` |
| platform=ios, who=iris, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-iris__state-idle__quiet-false.light.png` |
| platform=ios, who=iris, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-iris__state-working__quiet-true.dark.png` |
| platform=ios, who=iris, state=working, quiet=true | light | `MarkIcon/platform-ios__who-iris__state-working__quiet-true.light.png` |
| platform=ios, who=iris, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-iris__state-working__quiet-false.dark.png` |
| platform=ios, who=iris, state=working, quiet=false | light | `MarkIcon/platform-ios__who-iris__state-working__quiet-false.light.png` |
| platform=ios, who=sentry, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-sentry__state-idle__quiet-true.dark.png` |
| platform=ios, who=sentry, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-sentry__state-idle__quiet-true.light.png` |
| platform=ios, who=sentry, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-sentry__state-idle__quiet-false.dark.png` |
| platform=ios, who=sentry, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-sentry__state-idle__quiet-false.light.png` |
| platform=ios, who=sentry, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-sentry__state-working__quiet-true.dark.png` |
| platform=ios, who=sentry, state=working, quiet=true | light | `MarkIcon/platform-ios__who-sentry__state-working__quiet-true.light.png` |
| platform=ios, who=sentry, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-sentry__state-working__quiet-false.dark.png` |
| platform=ios, who=sentry, state=working, quiet=false | light | `MarkIcon/platform-ios__who-sentry__state-working__quiet-false.light.png` |
| platform=ios, who=acceptance, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-acceptance__state-idle__quiet-true.dark.png` |
| platform=ios, who=acceptance, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-acceptance__state-idle__quiet-true.light.png` |
| platform=ios, who=acceptance, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-acceptance__state-idle__quiet-false.dark.png` |
| platform=ios, who=acceptance, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-acceptance__state-idle__quiet-false.light.png` |
| platform=ios, who=acceptance, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-acceptance__state-working__quiet-true.dark.png` |
| platform=ios, who=acceptance, state=working, quiet=true | light | `MarkIcon/platform-ios__who-acceptance__state-working__quiet-true.light.png` |
| platform=ios, who=acceptance, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-acceptance__state-working__quiet-false.dark.png` |
| platform=ios, who=acceptance, state=working, quiet=false | light | `MarkIcon/platform-ios__who-acceptance__state-working__quiet-false.light.png` |
| platform=ios, who=nova, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-nova__state-idle__quiet-true.dark.png` |
| platform=ios, who=nova, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-nova__state-idle__quiet-true.light.png` |
| platform=ios, who=nova, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-nova__state-idle__quiet-false.dark.png` |
| platform=ios, who=nova, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-nova__state-idle__quiet-false.light.png` |
| platform=ios, who=nova, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-nova__state-working__quiet-true.dark.png` |
| platform=ios, who=nova, state=working, quiet=true | light | `MarkIcon/platform-ios__who-nova__state-working__quiet-true.light.png` |
| platform=ios, who=nova, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-nova__state-working__quiet-false.dark.png` |
| platform=ios, who=nova, state=working, quiet=false | light | `MarkIcon/platform-ios__who-nova__state-working__quiet-false.light.png` |
| platform=ios, who=person, state=idle, quiet=true | dark | `MarkIcon/platform-ios__who-person__state-idle__quiet-true.dark.png` |
| platform=ios, who=person, state=idle, quiet=true | light | `MarkIcon/platform-ios__who-person__state-idle__quiet-true.light.png` |
| platform=ios, who=person, state=idle, quiet=false | dark | `MarkIcon/platform-ios__who-person__state-idle__quiet-false.dark.png` |
| platform=ios, who=person, state=idle, quiet=false | light | `MarkIcon/platform-ios__who-person__state-idle__quiet-false.light.png` |
| platform=ios, who=person, state=working, quiet=true | dark | `MarkIcon/platform-ios__who-person__state-working__quiet-true.dark.png` |
| platform=ios, who=person, state=working, quiet=true | light | `MarkIcon/platform-ios__who-person__state-working__quiet-true.light.png` |
| platform=ios, who=person, state=working, quiet=false | dark | `MarkIcon/platform-ios__who-person__state-working__quiet-false.dark.png` |
| platform=ios, who=person, state=working, quiet=false | light | `MarkIcon/platform-ios__who-person__state-working__quiet-false.light.png` |
| platform=android, who=claude, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-claude__state-idle__quiet-true.dark.png` |
| platform=android, who=claude, state=idle, quiet=true | light | `MarkIcon/platform-android__who-claude__state-idle__quiet-true.light.png` |
| platform=android, who=claude, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-claude__state-idle__quiet-false.dark.png` |
| platform=android, who=claude, state=idle, quiet=false | light | `MarkIcon/platform-android__who-claude__state-idle__quiet-false.light.png` |
| platform=android, who=claude, state=working, quiet=true | dark | `MarkIcon/platform-android__who-claude__state-working__quiet-true.dark.png` |
| platform=android, who=claude, state=working, quiet=true | light | `MarkIcon/platform-android__who-claude__state-working__quiet-true.light.png` |
| platform=android, who=claude, state=working, quiet=false | dark | `MarkIcon/platform-android__who-claude__state-working__quiet-false.dark.png` |
| platform=android, who=claude, state=working, quiet=false | light | `MarkIcon/platform-android__who-claude__state-working__quiet-false.light.png` |
| platform=android, who=codex, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-codex__state-idle__quiet-true.dark.png` |
| platform=android, who=codex, state=idle, quiet=true | light | `MarkIcon/platform-android__who-codex__state-idle__quiet-true.light.png` |
| platform=android, who=codex, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-codex__state-idle__quiet-false.dark.png` |
| platform=android, who=codex, state=idle, quiet=false | light | `MarkIcon/platform-android__who-codex__state-idle__quiet-false.light.png` |
| platform=android, who=codex, state=working, quiet=true | dark | `MarkIcon/platform-android__who-codex__state-working__quiet-true.dark.png` |
| platform=android, who=codex, state=working, quiet=true | light | `MarkIcon/platform-android__who-codex__state-working__quiet-true.light.png` |
| platform=android, who=codex, state=working, quiet=false | dark | `MarkIcon/platform-android__who-codex__state-working__quiet-false.dark.png` |
| platform=android, who=codex, state=working, quiet=false | light | `MarkIcon/platform-android__who-codex__state-working__quiet-false.light.png` |
| platform=android, who=opencode, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-opencode__state-idle__quiet-true.dark.png` |
| platform=android, who=opencode, state=idle, quiet=true | light | `MarkIcon/platform-android__who-opencode__state-idle__quiet-true.light.png` |
| platform=android, who=opencode, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-opencode__state-idle__quiet-false.dark.png` |
| platform=android, who=opencode, state=idle, quiet=false | light | `MarkIcon/platform-android__who-opencode__state-idle__quiet-false.light.png` |
| platform=android, who=opencode, state=working, quiet=true | dark | `MarkIcon/platform-android__who-opencode__state-working__quiet-true.dark.png` |
| platform=android, who=opencode, state=working, quiet=true | light | `MarkIcon/platform-android__who-opencode__state-working__quiet-true.light.png` |
| platform=android, who=opencode, state=working, quiet=false | dark | `MarkIcon/platform-android__who-opencode__state-working__quiet-false.dark.png` |
| platform=android, who=opencode, state=working, quiet=false | light | `MarkIcon/platform-android__who-opencode__state-working__quiet-false.light.png` |
| platform=android, who=agy, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-agy__state-idle__quiet-true.dark.png` |
| platform=android, who=agy, state=idle, quiet=true | light | `MarkIcon/platform-android__who-agy__state-idle__quiet-true.light.png` |
| platform=android, who=agy, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-agy__state-idle__quiet-false.dark.png` |
| platform=android, who=agy, state=idle, quiet=false | light | `MarkIcon/platform-android__who-agy__state-idle__quiet-false.light.png` |
| platform=android, who=agy, state=working, quiet=true | dark | `MarkIcon/platform-android__who-agy__state-working__quiet-true.dark.png` |
| platform=android, who=agy, state=working, quiet=true | light | `MarkIcon/platform-android__who-agy__state-working__quiet-true.light.png` |
| platform=android, who=agy, state=working, quiet=false | dark | `MarkIcon/platform-android__who-agy__state-working__quiet-false.dark.png` |
| platform=android, who=agy, state=working, quiet=false | light | `MarkIcon/platform-android__who-agy__state-working__quiet-false.light.png` |
| platform=android, who=pi, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-pi__state-idle__quiet-true.dark.png` |
| platform=android, who=pi, state=idle, quiet=true | light | `MarkIcon/platform-android__who-pi__state-idle__quiet-true.light.png` |
| platform=android, who=pi, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-pi__state-idle__quiet-false.dark.png` |
| platform=android, who=pi, state=idle, quiet=false | light | `MarkIcon/platform-android__who-pi__state-idle__quiet-false.light.png` |
| platform=android, who=pi, state=working, quiet=true | dark | `MarkIcon/platform-android__who-pi__state-working__quiet-true.dark.png` |
| platform=android, who=pi, state=working, quiet=true | light | `MarkIcon/platform-android__who-pi__state-working__quiet-true.light.png` |
| platform=android, who=pi, state=working, quiet=false | dark | `MarkIcon/platform-android__who-pi__state-working__quiet-false.dark.png` |
| platform=android, who=pi, state=working, quiet=false | light | `MarkIcon/platform-android__who-pi__state-working__quiet-false.light.png` |
| platform=android, who=shell, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-shell__state-idle__quiet-true.dark.png` |
| platform=android, who=shell, state=idle, quiet=true | light | `MarkIcon/platform-android__who-shell__state-idle__quiet-true.light.png` |
| platform=android, who=shell, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-shell__state-idle__quiet-false.dark.png` |
| platform=android, who=shell, state=idle, quiet=false | light | `MarkIcon/platform-android__who-shell__state-idle__quiet-false.light.png` |
| platform=android, who=shell, state=working, quiet=true | dark | `MarkIcon/platform-android__who-shell__state-working__quiet-true.dark.png` |
| platform=android, who=shell, state=working, quiet=true | light | `MarkIcon/platform-android__who-shell__state-working__quiet-true.light.png` |
| platform=android, who=shell, state=working, quiet=false | dark | `MarkIcon/platform-android__who-shell__state-working__quiet-false.dark.png` |
| platform=android, who=shell, state=working, quiet=false | light | `MarkIcon/platform-android__who-shell__state-working__quiet-false.light.png` |
| platform=android, who=iris, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-iris__state-idle__quiet-true.dark.png` |
| platform=android, who=iris, state=idle, quiet=true | light | `MarkIcon/platform-android__who-iris__state-idle__quiet-true.light.png` |
| platform=android, who=iris, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-iris__state-idle__quiet-false.dark.png` |
| platform=android, who=iris, state=idle, quiet=false | light | `MarkIcon/platform-android__who-iris__state-idle__quiet-false.light.png` |
| platform=android, who=iris, state=working, quiet=true | dark | `MarkIcon/platform-android__who-iris__state-working__quiet-true.dark.png` |
| platform=android, who=iris, state=working, quiet=true | light | `MarkIcon/platform-android__who-iris__state-working__quiet-true.light.png` |
| platform=android, who=iris, state=working, quiet=false | dark | `MarkIcon/platform-android__who-iris__state-working__quiet-false.dark.png` |
| platform=android, who=iris, state=working, quiet=false | light | `MarkIcon/platform-android__who-iris__state-working__quiet-false.light.png` |
| platform=android, who=sentry, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-sentry__state-idle__quiet-true.dark.png` |
| platform=android, who=sentry, state=idle, quiet=true | light | `MarkIcon/platform-android__who-sentry__state-idle__quiet-true.light.png` |
| platform=android, who=sentry, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-sentry__state-idle__quiet-false.dark.png` |
| platform=android, who=sentry, state=idle, quiet=false | light | `MarkIcon/platform-android__who-sentry__state-idle__quiet-false.light.png` |
| platform=android, who=sentry, state=working, quiet=true | dark | `MarkIcon/platform-android__who-sentry__state-working__quiet-true.dark.png` |
| platform=android, who=sentry, state=working, quiet=true | light | `MarkIcon/platform-android__who-sentry__state-working__quiet-true.light.png` |
| platform=android, who=sentry, state=working, quiet=false | dark | `MarkIcon/platform-android__who-sentry__state-working__quiet-false.dark.png` |
| platform=android, who=sentry, state=working, quiet=false | light | `MarkIcon/platform-android__who-sentry__state-working__quiet-false.light.png` |
| platform=android, who=acceptance, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-acceptance__state-idle__quiet-true.dark.png` |
| platform=android, who=acceptance, state=idle, quiet=true | light | `MarkIcon/platform-android__who-acceptance__state-idle__quiet-true.light.png` |
| platform=android, who=acceptance, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-acceptance__state-idle__quiet-false.dark.png` |
| platform=android, who=acceptance, state=idle, quiet=false | light | `MarkIcon/platform-android__who-acceptance__state-idle__quiet-false.light.png` |
| platform=android, who=acceptance, state=working, quiet=true | dark | `MarkIcon/platform-android__who-acceptance__state-working__quiet-true.dark.png` |
| platform=android, who=acceptance, state=working, quiet=true | light | `MarkIcon/platform-android__who-acceptance__state-working__quiet-true.light.png` |
| platform=android, who=acceptance, state=working, quiet=false | dark | `MarkIcon/platform-android__who-acceptance__state-working__quiet-false.dark.png` |
| platform=android, who=acceptance, state=working, quiet=false | light | `MarkIcon/platform-android__who-acceptance__state-working__quiet-false.light.png` |
| platform=android, who=nova, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-nova__state-idle__quiet-true.dark.png` |
| platform=android, who=nova, state=idle, quiet=true | light | `MarkIcon/platform-android__who-nova__state-idle__quiet-true.light.png` |
| platform=android, who=nova, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-nova__state-idle__quiet-false.dark.png` |
| platform=android, who=nova, state=idle, quiet=false | light | `MarkIcon/platform-android__who-nova__state-idle__quiet-false.light.png` |
| platform=android, who=nova, state=working, quiet=true | dark | `MarkIcon/platform-android__who-nova__state-working__quiet-true.dark.png` |
| platform=android, who=nova, state=working, quiet=true | light | `MarkIcon/platform-android__who-nova__state-working__quiet-true.light.png` |
| platform=android, who=nova, state=working, quiet=false | dark | `MarkIcon/platform-android__who-nova__state-working__quiet-false.dark.png` |
| platform=android, who=nova, state=working, quiet=false | light | `MarkIcon/platform-android__who-nova__state-working__quiet-false.light.png` |
| platform=android, who=person, state=idle, quiet=true | dark | `MarkIcon/platform-android__who-person__state-idle__quiet-true.dark.png` |
| platform=android, who=person, state=idle, quiet=true | light | `MarkIcon/platform-android__who-person__state-idle__quiet-true.light.png` |
| platform=android, who=person, state=idle, quiet=false | dark | `MarkIcon/platform-android__who-person__state-idle__quiet-false.dark.png` |
| platform=android, who=person, state=idle, quiet=false | light | `MarkIcon/platform-android__who-person__state-idle__quiet-false.light.png` |
| platform=android, who=person, state=working, quiet=true | dark | `MarkIcon/platform-android__who-person__state-working__quiet-true.dark.png` |
| platform=android, who=person, state=working, quiet=true | light | `MarkIcon/platform-android__who-person__state-working__quiet-true.light.png` |
| platform=android, who=person, state=working, quiet=false | dark | `MarkIcon/platform-android__who-person__state-working__quiet-false.dark.png` |
| platform=android, who=person, state=working, quiet=false | light | `MarkIcon/platform-android__who-person__state-working__quiet-false.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg-bot-`, `--fg-muted`, `--fg-subtle`, `--fill-strong`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- span role=“img” aria-label=“{{name}}”
  - if `{{img}}`
    - img
  - if `{{mark}}`
    - svg
  - if `{{dots}}`
    - svg
  - if `{{shell}}`
    - svg
  - if `{{letter}}` “{{letter}}”

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “M”
- “0Z”
- “Claude Code”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZSBDb2RlPC90aXRsZT48cGF0aCBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0yMC45OTggMTAuOTQ5SDI0djMuMTAyaC0zdjMuMDI4aC0xLjQ4N1YyMEgxOHYtMi45MjFoLTEuNDg3VjIwSDE1di0yLjkyMUg5VjIwSDcuNDg4di0yLjkyMUg2VjIwSDQuNDg3di0yLjkyMUgzVjE0LjA1SDBWMTAuOTVoM1Y1aDE3Ljk5OHY1Ljk0OXpNNiAxMC45NDloMS40ODhWOC4xMDJINnYyLjg0N3ptMTAuNTEgMEgxOFY4LjEwMmgtMS40OXYyLjg0N3oiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0iZXZlbm9kZCI+PC9wYXRoPjwvc3ZnPg==”
- “Codex”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIyIDIgMjAgMjAiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNvZGV4PC90aXRsZT48cGF0aCBkPSJNOS4wNjQgMy4zNDRhNC41NzggNC41NzggMCAwMTIuMjg1LS4zMTJjMSAuMTE1IDEuODkxLjU0IDIuNjczIDEuMjc1LjAxLjAxLjAyNC4wMTcuMDM3LjAyMWEuMDkuMDkgMCAwMC4wNDMgMCA0LjU1IDQuNTUgMCAwMTMuMDQ2LjI3NWwuMDQ3LjAyMi4xMTYuMDU3YTQuNTgxIDQuNTgxIDAgMDEyLjE4OCAyLjM5OWMuMjA5LjUxLjMxMyAxLjA0MS4zMTUgMS41OTVhNC4yNCA0LjI0IDAgMDEtLjEzNCAxLjIyMy4xMjMuMTIzIDAgMDAuMDMuMTE1Yy41OTQuNjA3Ljk4OCAxLjMzIDEuMTgzIDIuMTcuMjg5IDEuNDI1LS4wMDcgMi43MS0uODg3IDMuODU0bC0uMTM2LjE2NmE0LjU0OCA0LjU0OCAwIDAxLTIuMjAxIDEuMzg4LjEyMy4xMjMgMCAwMC0uMDgxLjA3NmMtLjE5MS41NTEtLjM4MyAxLjAyMy0uNzQgMS40OTQtLjkgMS4xODctMi4yMjIgMS44NDYtMy43MTEgMS44MzgtMS4xODctLjAwNi0yLjIzOS0uNDQtMy4xNTctMS4zMDJhLjEwNy4xMDcgMCAwMC0uMTA1LS4wMjRjLS4zODguMTI1LS43OC4xNDMtMS4yMDQuMTM4YTQuNDQxIDQuNDQxIDAgMDEtMS45NDUtLjQ2NiA0LjU0NCA0LjU0NCAwIDAxLTEuNjEtMS4zMzVjLS4xNTItLjIwMi0uMzAzLS4zOTItLjQxNC0uNjE3YTUuODEgNS44MSAwIDAxLS4zNy0uOTYxIDQuNTgyIDQuNTgyIDAgMDEtLjAxNC0yLjI5OC4xMjQuMTI0IDAgMDAuMDA2LS4wNTYuMDg1LjA4NSAwIDAwLS4wMjctLjA0OCA0LjQ2NyA0LjQ2NyAwIDAxLTEuMDM0LTEuNjUxIDMuODk2IDMuODk2IDAgMDEtLjI1MS0xLjE5MiA1LjE4OSA1LjE4OSAwIDAxLjE0MS0xLjZjLjMzNy0xLjExMi45ODItMS45ODUgMS45MzMtMi42MTguMjEyLS4xNDEuNDEzLS4yNTEuNjAxLS4zMy4yMTUtLjA4OS40My0uMTY0LjY0Ni0uMjI3YS4wOTguMDk4IDAgMDAuMDY1LS4wNjYgNC41MSA0LjUxIDAgMDEuODI5LTEuNjE1IDQuNTM1IDQuNTM1IDAgMDExLjgzNy0xLjM4OHptMy40ODIgMTAuNTY1YS42MzcuNjM3IDAgMDAwIDEuMjcyaDMuNjM2YS42MzcuNjM3IDAgMTAwLTEuMjcyaC0zLjYzNnpNOC40NjIgOS4yM2EuNjM3LjYzNyAwIDAwLTEuMTA2LjYzMWwxLjI3MiAyLjIyNC0xLjI2NiAyLjEzNmEuNjM2LjYzNiAwIDEwMS4wOTUuNjQ5bDEuNDU0LTIuNDU1YS42MzYuNjM2IDAgMDAuMDA1LS42NEw4LjQ2MiA5LjIzeiIgZmlsbD0idXJsKCNsb2JlLWljb25zLWNvZGV4LV9SXzBfKSI+PC9wYXRoPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaWQ9ImxvYmUtaWNvbnMtY29kZXgtX1JfMF8iIHgxPSIxMiIgeDI9IjEyIiB5MT0iMyIgeTI9IjIxIj48c3RvcCBzdG9wLWNvbG9yPSIjQjFBN0ZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIuNSIgc3RvcC1jb2xvcj0iIzdBOURGRiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzM5NDFGRiI+PC9zdG9wPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjwvc3ZnPg==”
- “Antigravity”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkFudGlncmF2aXR5PC90aXRsZT48bWFzayBoZWlnaHQ9IjIzIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0wLV9SXzBfIiBtYXNrVW5pdHM9InVzZXJTcGFjZU9uVXNlIiB3aWR0aD0iMjQiIHg9IjAiIHk9IjEiPjxwYXRoIGQ9Ik0yMS43NTEgMjIuNjA3YzEuMzQgMS4wMDUgMy4zNS4zMzUgMS41MDgtMS41MDhDMTcuNzMgMTUuNzQgMTguOTA0IDEgMTIuMDM3IDEgNS4xNyAxIDYuMzQyIDE1Ljc0LjgxNSAyMS4xYy0yLjAxIDIuMDA5LjE2NyAyLjUxMSAxLjUwNyAxLjUwNiA1LjE5Mi0zLjUxNyA0Ljg1Ny05LjcxNCA5LjcxNS05LjcxNCA0Ljg1NyAwIDQuNTIyIDYuMTk3IDkuNzE0IDkuNzE1eiIgZmlsbD0iI2ZmZiI+PC9wYXRoPjwvbWFzaz48ZyBtYXNrPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktMC1fUl8wXykiPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTEtX1JfMF8pIj48cGF0aCBkPSJNLTEuMDE4LTMuOTkyYy0uNDA4IDMuNTkxIDIuNjg2IDYuODkgNi45MSA3LjM3IDQuMjI1LjQ4IDcuOTgtMi4wNDMgOC4zODctNS42MzMuNDA4LTMuNTktMi42ODYtNi44OS02LjkxLTcuMzctNC4yMjUtLjQ3OS03Ljk4IDIuMDQzLTguMzg3IDUuNjMzeiIgZmlsbD0iI0ZGRTQzMiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0yLV9SXzBfKSI+PHBhdGggZD0iTTE1LjI2OSA3Ljc0N2MxLjA1OCA0LjU1NyA1LjY5MSA3LjM3NCAxMC4zNDggNi4yOTMgNC42NTctMS4wODIgNy41NzUtNS42NTMgNi41MTYtMTAuMjEtMS4wNTgtNC41NTYtNS42OTEtNy4zNzQtMTAuMzQ4LTYuMjkyLTQuNjU3IDEuMDgyLTcuNTc1IDUuNjUzLTYuNTE2IDEwLjIxeiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0zLV9SXzBfKSI+PHBhdGggZD0iTS0xMi40NDMgMTAuODA0YzEuMzM4IDQuNzAzIDcuMzYgNy4xMSAxMy40NTMgNS4zNzggNi4wOTItMS43MzMgOS45NDctNi45NSA4LjYxLTExLjY1MkM4LjI4Mi0uMTczIDIuMjYtMi41OC0zLjgzMy0uODQ4LTkuOTI1Ljg4NC0xMy43OCA2LjEtMTIuNDQzIDEwLjgwNHoiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNC1fUl8wXykiPjxwYXRoIGQ9Ik0tMTIuNDQzIDEwLjgwNGMxLjMzOCA0LjcwMyA3LjM2IDcuMTEgMTMuNDUzIDUuMzc4IDYuMDkyLTEuNzMzIDkuOTQ3LTYuOTUgOC42MS0xMS42NTJDOC4yODItLjE3MyAyLjI2LTIuNTgtMy44MzMtLjg0OC05LjkyNS44ODQtMTMuNzggNi4xLTEyLjQ0MyAxMC44MDR6IiBmaWxsPSIjMDBCOTVDIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTUtX1JfMF8pIj48cGF0aCBkPSJNLTcuNjA4IDE0LjcwM2MzLjM1MiAzLjQyNCA5LjEyNiAzLjIwOCAxMi44OTYtLjQ4MyAzLjc3LTMuNjkgNC4xMDgtOS40NTkuNzU2LTEyLjg4M0MyLjY5LTIuMDg3LTMuMDgzLTEuODcxLTYuODUzIDEuODJjLTMuNzcgMy42OS00LjEwOCA5LjQ1OC0uNzU1IDEyLjg4M3oiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNi1fUl8wXykiPjxwYXRoIGQ9Ik05LjkzMiAyNy42MTdjMS4wNCA0LjQ4MiA1LjM4NCA3LjMwMyA5LjcgNi4zIDQuMzE2LTEuMDAyIDYuOTcxLTUuNDQ4IDUuOTMtOS45My0xLjA0LTQuNDgzLTUuMzg0LTcuMzA0LTkuNy02LjMwMS00LjMxNiAxLjAwMi02Ljk3MSA1LjQ0OC01LjkzIDkuOTN6IiBmaWxsPSIjMzE4NkZGIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTctX1JfMF8pIj48cGF0aCBkPSJNMi41NzItOC4xODVDLjM5Mi0zLjMyOSAyLjc3OCAyLjQ3MiA3LjkgNC43NzFjNS4xMjIgMi4zIDExLjA0Mi4yMjcgMTMuMjIyLTQuNjMgMi4xOC00Ljg1NS0uMjA1LTEwLjY1Ni01LjMyNy0xMi45NTUtNS4xMjItMi4zLTExLjA0Mi0uMjI3LTEzLjIyMiA0LjYzeiIgZmlsbD0iI0ZCQkMwNCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS04LV9SXzBfKSI+PHBhdGggZD0iTS0zLjI2NyAzOC42ODZjLTUuMjc3LTIuMDcyIDMuNzQyLTE5LjExNyA1Ljk4NC0yNC44MyAyLjI0My01LjcxMiA4LjM0LTguNjY0IDEzLjYxNi02LjU5MiA1LjI3OCAyLjA3MSAxMS41MzMgMTMuNDgyIDkuMjkgMTkuMTk1LTIuMjQyIDUuNzEzLTIzLjYxMyAxNC4yOTgtMjguODkgMTIuMjI3eiIgZmlsbD0iIzMxODZGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS05LV9SXzBfKSI+PHBhdGggZD0iTTI4LjcxIDE3LjQ3MWMtMS40MTMgMS42NDktNS4xLjgwOC04LjIzNi0xLjg3OC0zLjEzNS0yLjY4Ny00LjUzMS02LjIwMS0zLjExOC03Ljg1IDEuNDEyLTEuNjQ5IDUuMS0uODA4IDguMjM1IDEuODc4czQuNTMyIDYuMiAzLjExOSA3Ljg1eiIgZmlsbD0iIzc0OUJGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXykiPjxwYXRoIGQ9Ik0xOC4xNjMgOS4wNzdjNS44MSAzLjkzIDEyLjUwMiA0LjE5IDE0Ljk0Ni41NzcgMi40NDMtMy42MTItLjI4Ny05LjcyNy02LjA5OC0xMy42NTgtNS44MS0zLjkzMS0xMi41MDItNC4xOS0xNC45NDYtLjU3Ny0yLjQ0MyAzLjYxMi4yODcgOS43MjcgNi4wOTggMTMuNjU4eiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXykiPjxwYXRoIGQ9Ik0tLjkxNSAyLjY4NGMtMS40NCAzLjQ3My0uOTcgNi45NjcgMS4wNSA3LjgwNCAyLjAyLjgzNyA0LjgyNC0xLjMgNi4yNjQtNC43NzIgMS40NC0zLjQ3My45Ny02Ljk2Ny0xLjA1LTcuODA0LTIuMDItLjgzNy00LjgyNCAxLjMtNi4yNjQgNC43NzJ6IiBmaWxsPSIjRkZFRTQ4Ij48L3BhdGg+PC9nPjwvZz48ZGVmcz48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjE3LjU4NyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMS1fUl8wXyIgd2lkdGg9IjE5LjgzOCIgeD0iLTMuMjg4IiB5PSItMTEuOTE3Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIxLjExNyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM4LjU2NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMi1fUl8wXyIgd2lkdGg9IjM4LjkiIHg9IjQuMjUxIiB5PSItMTMuNDkzIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI1LjQiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNi41MTciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTMtX1JfMF8iIHdpZHRoPSI0MC45NTUiIHg9Ii0yMS44ODkiIHk9Ii0xMC41OTIiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjQuNTkxIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzYuNTE3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS00LV9SXzBfIiB3aWR0aD0iNDAuOTU1IiB4PSItMjEuODg5IiB5PSItMTAuNTkyIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjU5MSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM2LjU5NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNS1fUl8wXyIgd2lkdGg9IjM2LjYzMiIgeD0iLTE5LjA5OSIgeT0iLTEwLjI3OCI+PGZlRmxvb2QgZmxvb2Qtb3BhY2l0eT0iMCIgcmVzdWx0PSJCYWNrZ3JvdW5kSW1hZ2VGaXgiPjwvZmVGbG9vZD48ZmVCbGVuZCBpbj0iU291cmNlR3JhcGhpYyIgaW4yPSJCYWNrZ3JvdW5kSW1hZ2VGaXgiIHJlc3VsdD0ic2hhcGUiPjwvZmVCbGVuZD48ZmVHYXVzc2lhbkJsdXIgcmVzdWx0PSJlZmZlY3QxX2ZvcmVncm91bmRCbHVyXzk3N18xMTUiIHN0ZERldmlhdGlvbj0iNC41OTEiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNC4wODciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTYtX1JfMF8iIHdpZHRoPSIzMy41MzMiIHg9Ii45ODEiIHk9IjguNzU4Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjM2MyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM1LjI3NiIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNy1fUl8wXyIgd2lkdGg9IjM1Ljk3OCIgeD0iLTYuMTQzIiB5PSItMjEuNjU5Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjk1NCI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjQ2LjUyMyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOC1fUl8wXyIgd2lkdGg9IjQ1LjExNCIgeD0iLTExLjk2IiB5PSItLjQ2Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjUzMSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjI0LjA1NCIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOS1fUl8wXyIgd2lkdGg9IjI1LjA5NCIgeD0iMTAuNDg1IiB5PSIuNTgiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMTU5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzAuMDA3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXyIgd2lkdGg9IjMzLjUwOCIgeD0iNS44MzMiIHk9Ii0xMi40NjciPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjIuNjY5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMjYuMTUxIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXyIgd2lkdGg9IjIyLjE5NCIgeD0iLTguMzU1IiB5PSItOC44NzYiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMzAzIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjwvZGVmcz48L3N2Zz4=”
- “OpenCode”
- “M16 6H8v12h8V6zm4 16H4V2h16v20z”
- “Pi”
- “M2.610 2.610H16.690V12H12V16.690H7.310V21.390H2.610ZM7.310 7.310V12H12V7.310ZM16.690 12H21.390V21.390H16.690Z”
- “Iris”
- “Sentry on-call”
- “PR acceptance”
- “Nova”
- “L”
- “Terminal”
- “Person”
