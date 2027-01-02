<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · BotReply what a Bot does, writes and remembers (BotReply)

- Source: [BotReply.dc.html](../BotReply.dc.html)
- Source hash: `sha256:18c30882abe136a8`
- Page title: Component · Bot reply
- Group: Shared components
- Preview size: 680 × 170
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `state` | enum | thinking / step / stepLong / writing / stopped / withdrawn / remembered / corrected / forgot / undone / rememberedMany / summaryFailed | "writing" |
| `width` | enum | wide / narrow | "wide" |
| `who` | data | — | — |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, width=wide, state=thinking / step / stepLong | desktop | partial | 0 |
| platform=desk, width=wide, state=writing | desktop | partial | 0 |
| platform=desk, width=wide, state=stopped / withdrawn | desktop | partial | 0 |
| platform=desk, width=wide, state=summaryFailed | desktop | partial | 0 |
| platform=desk, width=wide, state=remembered / corrected / forgot / undone / rememberedMany | desktop | partial | 0 |
| platform=desk, width=wide, state=thinking / step / stepLong | web | partial | 0 |
| platform=desk, width=wide, state=writing | web | partial | 0 |
| platform=desk, width=wide, state=stopped / withdrawn | web | partial | 0 |
| platform=desk, width=wide, state=summaryFailed | web | partial | 0 |
| platform=desk, width=wide, state=remembered / corrected / forgot / undone / rememberedMany | web | partial | 0 |
| platform=ios, width=wide, state=thinking / step / stepLong | ios | partial | 0 |
| platform=ios, width=wide, state=writing | ios | partial | 0 |
| platform=ios, width=wide, state=stopped / withdrawn | ios | partial | 0 |
| platform=ios, width=wide, state=summaryFailed | ios | partial | 0 |
| platform=ios, width=wide, state=remembered / corrected / forgot / undone / rememberedMany | ios | partial | 0 |
| platform=android, width=wide, state=thinking / step / stepLong | android | partial | 0 |
| platform=android, width=wide, state=writing | android | partial | 0 |
| platform=android, width=wide, state=stopped / withdrawn | android | partial | 0 |
| platform=android, width=wide, state=summaryFailed | android | partial | 0 |
| platform=android, width=wide, state=remembered / corrected / forgot / undone / rememberedMany | android | partial | 0 |
| platform=desk, width=narrow, state=withdrawn | desktop | not-started | 0 |
| platform=desk, width=narrow, state=summaryFailed | desktop | partial | 0 |
| platform=desk, width=narrow, state=corrected | desktop | partial | 0 |
| platform=desk, width=narrow, state=withdrawn | web | not-started | 0 |
| platform=desk, width=narrow, state=summaryFailed | web | partial | 0 |
| platform=desk, width=narrow, state=corrected | web | partial | 0 |

State screenshots (run `pnpm design:render BotReply` into `docs/design/export/BotReply/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, state=thinking, width=wide | dark | `BotReply/platform-desk__state-thinking__width-wide.dark.png` |
| platform=desk, state=thinking, width=wide | light | `BotReply/platform-desk__state-thinking__width-wide.light.png` |
| platform=desk, state=step, width=wide | dark | `BotReply/platform-desk__state-step__width-wide.dark.png` |
| platform=desk, state=step, width=wide | light | `BotReply/platform-desk__state-step__width-wide.light.png` |
| platform=desk, state=stepLong, width=wide | dark | `BotReply/platform-desk__state-stepLong__width-wide.dark.png` |
| platform=desk, state=stepLong, width=wide | light | `BotReply/platform-desk__state-stepLong__width-wide.light.png` |
| platform=desk, state=writing, width=wide | dark | `BotReply/platform-desk__state-writing__width-wide.dark.png` |
| platform=desk, state=writing, width=wide | light | `BotReply/platform-desk__state-writing__width-wide.light.png` |
| platform=desk, state=stopped, width=wide | dark | `BotReply/platform-desk__state-stopped__width-wide.dark.png` |
| platform=desk, state=stopped, width=wide | light | `BotReply/platform-desk__state-stopped__width-wide.light.png` |
| platform=desk, state=withdrawn, width=wide | dark | `BotReply/platform-desk__state-withdrawn__width-wide.dark.png` |
| platform=desk, state=withdrawn, width=wide | light | `BotReply/platform-desk__state-withdrawn__width-wide.light.png` |
| platform=desk, state=summaryFailed, width=wide | dark | `BotReply/platform-desk__state-summaryFailed__width-wide.dark.png` |
| platform=desk, state=summaryFailed, width=wide | light | `BotReply/platform-desk__state-summaryFailed__width-wide.light.png` |
| platform=desk, state=remembered, width=wide | dark | `BotReply/platform-desk__state-remembered__width-wide.dark.png` |
| platform=desk, state=remembered, width=wide | light | `BotReply/platform-desk__state-remembered__width-wide.light.png` |
| platform=desk, state=corrected, width=wide | dark | `BotReply/platform-desk__state-corrected__width-wide.dark.png` |
| platform=desk, state=corrected, width=wide | light | `BotReply/platform-desk__state-corrected__width-wide.light.png` |
| platform=desk, state=forgot, width=wide | dark | `BotReply/platform-desk__state-forgot__width-wide.dark.png` |
| platform=desk, state=forgot, width=wide | light | `BotReply/platform-desk__state-forgot__width-wide.light.png` |
| platform=desk, state=undone, width=wide | dark | `BotReply/platform-desk__state-undone__width-wide.dark.png` |
| platform=desk, state=undone, width=wide | light | `BotReply/platform-desk__state-undone__width-wide.light.png` |
| platform=desk, state=rememberedMany, width=wide | dark | `BotReply/platform-desk__state-rememberedMany__width-wide.dark.png` |
| platform=desk, state=rememberedMany, width=wide | light | `BotReply/platform-desk__state-rememberedMany__width-wide.light.png` |
| platform=ios, state=thinking, width=wide | dark | `BotReply/platform-ios__state-thinking__width-wide.dark.png` |
| platform=ios, state=thinking, width=wide | light | `BotReply/platform-ios__state-thinking__width-wide.light.png` |
| platform=ios, state=step, width=wide | dark | `BotReply/platform-ios__state-step__width-wide.dark.png` |
| platform=ios, state=step, width=wide | light | `BotReply/platform-ios__state-step__width-wide.light.png` |
| platform=ios, state=stepLong, width=wide | dark | `BotReply/platform-ios__state-stepLong__width-wide.dark.png` |
| platform=ios, state=stepLong, width=wide | light | `BotReply/platform-ios__state-stepLong__width-wide.light.png` |
| platform=ios, state=writing, width=wide | dark | `BotReply/platform-ios__state-writing__width-wide.dark.png` |
| platform=ios, state=writing, width=wide | light | `BotReply/platform-ios__state-writing__width-wide.light.png` |
| platform=ios, state=stopped, width=wide | dark | `BotReply/platform-ios__state-stopped__width-wide.dark.png` |
| platform=ios, state=stopped, width=wide | light | `BotReply/platform-ios__state-stopped__width-wide.light.png` |
| platform=ios, state=withdrawn, width=wide | dark | `BotReply/platform-ios__state-withdrawn__width-wide.dark.png` |
| platform=ios, state=withdrawn, width=wide | light | `BotReply/platform-ios__state-withdrawn__width-wide.light.png` |
| platform=ios, state=summaryFailed, width=wide | dark | `BotReply/platform-ios__state-summaryFailed__width-wide.dark.png` |
| platform=ios, state=summaryFailed, width=wide | light | `BotReply/platform-ios__state-summaryFailed__width-wide.light.png` |
| platform=ios, state=remembered, width=wide | dark | `BotReply/platform-ios__state-remembered__width-wide.dark.png` |
| platform=ios, state=remembered, width=wide | light | `BotReply/platform-ios__state-remembered__width-wide.light.png` |
| platform=ios, state=corrected, width=wide | dark | `BotReply/platform-ios__state-corrected__width-wide.dark.png` |
| platform=ios, state=corrected, width=wide | light | `BotReply/platform-ios__state-corrected__width-wide.light.png` |
| platform=ios, state=forgot, width=wide | dark | `BotReply/platform-ios__state-forgot__width-wide.dark.png` |
| platform=ios, state=forgot, width=wide | light | `BotReply/platform-ios__state-forgot__width-wide.light.png` |
| platform=ios, state=undone, width=wide | dark | `BotReply/platform-ios__state-undone__width-wide.dark.png` |
| platform=ios, state=undone, width=wide | light | `BotReply/platform-ios__state-undone__width-wide.light.png` |
| platform=ios, state=rememberedMany, width=wide | dark | `BotReply/platform-ios__state-rememberedMany__width-wide.dark.png` |
| platform=ios, state=rememberedMany, width=wide | light | `BotReply/platform-ios__state-rememberedMany__width-wide.light.png` |
| platform=android, state=thinking, width=wide | dark | `BotReply/platform-android__state-thinking__width-wide.dark.png` |
| platform=android, state=thinking, width=wide | light | `BotReply/platform-android__state-thinking__width-wide.light.png` |
| platform=android, state=step, width=wide | dark | `BotReply/platform-android__state-step__width-wide.dark.png` |
| platform=android, state=step, width=wide | light | `BotReply/platform-android__state-step__width-wide.light.png` |
| platform=android, state=stepLong, width=wide | dark | `BotReply/platform-android__state-stepLong__width-wide.dark.png` |
| platform=android, state=stepLong, width=wide | light | `BotReply/platform-android__state-stepLong__width-wide.light.png` |
| platform=android, state=writing, width=wide | dark | `BotReply/platform-android__state-writing__width-wide.dark.png` |
| platform=android, state=writing, width=wide | light | `BotReply/platform-android__state-writing__width-wide.light.png` |
| platform=android, state=stopped, width=wide | dark | `BotReply/platform-android__state-stopped__width-wide.dark.png` |
| platform=android, state=stopped, width=wide | light | `BotReply/platform-android__state-stopped__width-wide.light.png` |
| platform=android, state=withdrawn, width=wide | dark | `BotReply/platform-android__state-withdrawn__width-wide.dark.png` |
| platform=android, state=withdrawn, width=wide | light | `BotReply/platform-android__state-withdrawn__width-wide.light.png` |
| platform=android, state=summaryFailed, width=wide | dark | `BotReply/platform-android__state-summaryFailed__width-wide.dark.png` |
| platform=android, state=summaryFailed, width=wide | light | `BotReply/platform-android__state-summaryFailed__width-wide.light.png` |
| platform=android, state=remembered, width=wide | dark | `BotReply/platform-android__state-remembered__width-wide.dark.png` |
| platform=android, state=remembered, width=wide | light | `BotReply/platform-android__state-remembered__width-wide.light.png` |
| platform=android, state=corrected, width=wide | dark | `BotReply/platform-android__state-corrected__width-wide.dark.png` |
| platform=android, state=corrected, width=wide | light | `BotReply/platform-android__state-corrected__width-wide.light.png` |
| platform=android, state=forgot, width=wide | dark | `BotReply/platform-android__state-forgot__width-wide.dark.png` |
| platform=android, state=forgot, width=wide | light | `BotReply/platform-android__state-forgot__width-wide.light.png` |
| platform=android, state=undone, width=wide | dark | `BotReply/platform-android__state-undone__width-wide.dark.png` |
| platform=android, state=undone, width=wide | light | `BotReply/platform-android__state-undone__width-wide.light.png` |
| platform=android, state=rememberedMany, width=wide | dark | `BotReply/platform-android__state-rememberedMany__width-wide.dark.png` |
| platform=android, state=rememberedMany, width=wide | light | `BotReply/platform-android__state-rememberedMany__width-wide.light.png` |
| platform=desk, state=withdrawn, width=narrow | dark | `BotReply/platform-desk__state-withdrawn__width-narrow.dark.png` |
| platform=desk, state=withdrawn, width=narrow | light | `BotReply/platform-desk__state-withdrawn__width-narrow.light.png` |
| platform=desk, state=summaryFailed, width=narrow | dark | `BotReply/platform-desk__state-summaryFailed__width-narrow.dark.png` |
| platform=desk, state=summaryFailed, width=narrow | light | `BotReply/platform-desk__state-summaryFailed__width-narrow.light.png` |
| platform=desk, state=corrected, width=narrow | dark | `BotReply/platform-desk__state-corrected__width-narrow.dark.png` |
| platform=desk, state=corrected, width=narrow | light | `BotReply/platform-desk__state-corrected__width-narrow.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{mark}}, state=working, size=22)

## Token

`--fg`, `--fg-muted`, `--fill-hover`, `--font-sans`, `--line-control`, `--radius-row`, `--surface-canvas`, `--surface-card-plain`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{words}}`
  - p
    - “{{words}}”
    - if `{{fresh}}` “{{fresh}}”
- if `{{step}}`
  - p role=“status”
    - if `{{mark}}`
      - component **MarkIcon**
    - “{{step}}”
    - if `{{time}}` “{{time}}”
- each `{{notes}}` as `n`
  - if `{{n.lead}}` “{{n.lead}}”
  - if `{{n.old}}` “{{n.old}}”
  - “{{n.text}}”
  - if `{{n.action}}`
    - button type=“button” “{{n.action}}”

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Sigo 0.2.0 lets a Bot look after several conversations at once. Your computers stay in reach from the phone,”
- “Thinking”
- “Reading what was merged”
- “Waiting for Linear”
- “1m 20s”
- “and a terminal opens the way you left it”
- “Stopped”
- “The release notes are done. I also posted them in #eng (Telegram), so that the team can read along.”
- “Withdrawn.”
- “Iris used something it is not allowed to use, so do not rely on this.”
- “Try again”
- “Use pnpm, never npm”
- “Undo”
- “Release on Thursdays”
- “Release on Fridays”
- “Ken is away until January 12”
- “Remembered 5 things”
- “Show”
- “Iris could not sum up the older messages. Nothing is lost, but its answers are slower until it can.”
