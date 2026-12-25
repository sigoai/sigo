<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatPanel the agent’s own screen in chat (ChatPanel)

- Source: [ChatPanel.dc.html](../ChatPanel.dc.html)
- Source hash: `sha256:ff2cb3f8b7c7ad5f`
- Page title: Component · Chat panel
- Group: Shared components
- Preview size: 640 × 380
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `platform` | enum | desk / ios / android | "desk" |
| `theme` | enum | dark / light | "dark" |
| `panel` | enum | menu / page / password / signIn / stop / whole | "menu" |
| `title` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, panel=menu / page / password / signIn / stop / whole | desktop | partial | 0 |
| platform=ios, panel=menu / page / password / signIn / stop / whole | ios | partial | 0 |
| platform=android, panel=menu / page / password / signIn / stop / whole | android | not-started | 0 |

State screenshots (run `pnpm design:render ChatPanel` into `docs/design/export/ChatPanel/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, panel=menu | dark | `ChatPanel/platform-desk__panel-menu.dark.png` |
| platform=desk, panel=menu | light | `ChatPanel/platform-desk__panel-menu.light.png` |
| platform=desk, panel=page | dark | `ChatPanel/platform-desk__panel-page.dark.png` |
| platform=desk, panel=page | light | `ChatPanel/platform-desk__panel-page.light.png` |
| platform=desk, panel=password | dark | `ChatPanel/platform-desk__panel-password.dark.png` |
| platform=desk, panel=password | light | `ChatPanel/platform-desk__panel-password.light.png` |
| platform=desk, panel=signIn | dark | `ChatPanel/platform-desk__panel-signIn.dark.png` |
| platform=desk, panel=signIn | light | `ChatPanel/platform-desk__panel-signIn.light.png` |
| platform=desk, panel=stop | dark | `ChatPanel/platform-desk__panel-stop.dark.png` |
| platform=desk, panel=stop | light | `ChatPanel/platform-desk__panel-stop.light.png` |
| platform=desk, panel=whole | dark | `ChatPanel/platform-desk__panel-whole.dark.png` |
| platform=desk, panel=whole | light | `ChatPanel/platform-desk__panel-whole.light.png` |
| platform=ios, panel=menu | dark | `ChatPanel/platform-ios__panel-menu.dark.png` |
| platform=ios, panel=menu | light | `ChatPanel/platform-ios__panel-menu.light.png` |
| platform=ios, panel=page | dark | `ChatPanel/platform-ios__panel-page.dark.png` |
| platform=ios, panel=page | light | `ChatPanel/platform-ios__panel-page.light.png` |
| platform=ios, panel=password | dark | `ChatPanel/platform-ios__panel-password.dark.png` |
| platform=ios, panel=password | light | `ChatPanel/platform-ios__panel-password.light.png` |
| platform=ios, panel=signIn | dark | `ChatPanel/platform-ios__panel-signIn.dark.png` |
| platform=ios, panel=signIn | light | `ChatPanel/platform-ios__panel-signIn.light.png` |
| platform=ios, panel=stop | dark | `ChatPanel/platform-ios__panel-stop.dark.png` |
| platform=ios, panel=stop | light | `ChatPanel/platform-ios__panel-stop.light.png` |
| platform=ios, panel=whole | dark | `ChatPanel/platform-ios__panel-whole.dark.png` |
| platform=ios, panel=whole | light | `ChatPanel/platform-ios__panel-whole.light.png` |
| platform=android, panel=menu | dark | `ChatPanel/platform-android__panel-menu.dark.png` |
| platform=android, panel=menu | light | `ChatPanel/platform-android__panel-menu.light.png` |
| platform=android, panel=page | dark | `ChatPanel/platform-android__panel-page.dark.png` |
| platform=android, panel=page | light | `ChatPanel/platform-android__panel-page.light.png` |
| platform=android, panel=password | dark | `ChatPanel/platform-android__panel-password.dark.png` |
| platform=android, panel=password | light | `ChatPanel/platform-android__panel-password.light.png` |
| platform=android, panel=signIn | dark | `ChatPanel/platform-android__panel-signIn.dark.png` |
| platform=android, panel=signIn | light | `ChatPanel/platform-android__panel-signIn.light.png` |
| platform=android, panel=stop | dark | `ChatPanel/platform-android__panel-stop.dark.png` |
| platform=android, panel=stop | light | `ChatPanel/platform-android__panel-stop.light.png` |
| platform=android, panel=whole | dark | `ChatPanel/platform-android__panel-whole.dark.png` |
| platform=android, panel=whole | light | `ChatPanel/platform-android__panel-whole.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--radius-capsule`, `--status-done`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{label}}”
  - if `{{title}}`
    - p “{{title}}”
    - p “{{text}}”
  - div role=“log” aria-label=“{{screenLabel}}”
    - each `{{lines}}` as `l`
      - each `{{l.parts}}` as `p` “{{p.text}}”
  - if `{{hasKeys}}`
    - div role=“toolbar” aria-label=“Keys”
      - if `{{link}}`
        - button type=“button” “{{link}}”
      - each `{{words}}` as `k`
        - button aria-label=“{{k.label}}” type=“button”
          - “{{k.text}}”
          - if `{{k.key}}` “{{k.key}}”
      - if `{{arrows}}`
        - div role=“group” aria-label=“Arrow keys”
          - each `{{arrows}}` as `k`
            - button aria-label=“{{k.label}}” type=“button”
              - svg

## Copy

### Template

- “Keys”
- “Arrow keys”

### Script (default data and state-switched copy)

- “Up”
- “M12 19V5M5 12l7-7 7 7”
- “Down”
- “M12 5v14M5 12l7 7 7-7”
- “Left”
- “M19 12H5M12 5l-7 7 7 7”
- “Right”
- “M5 12h14M12 5l7 7-7 7”
- “, key”
- “Antigravity”
- “Claude Code”
- “Use this session only”
- “Save”
- “Cancel”
- “Select model”
- “Your pick is the default for new sessions. For other models, use --model.”
- “Default (recommended)”
- “Opus 5.6 · For complex work and everyday tasks”
- “Opus 5.6”
- “For complex work and everyday tasks”
- “Fable 5.2”
- “For your toughest challenges”
- “Sonnet 5.6”
- “Most efficient for simpler tasks”
- “Haiku 5.5”
- “Fastest for quick answers”
- “More models”
- “● High effort”
- “←/→ to adjust”
- “Close”
- “Settings”
- “Status”
- “Config Usage Stats”
- “SIGO-13 wrap-up”
- “~/code/sigo”
- “Claude Pro account”
- “opus (claude-opus-5-6)”
- “sudo powermetrics -n 1”
- “Open sign-in page”
- “Login”
- “https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c…”
- “Stop did not take effect”
- “Claude Code still works. These are its own keys.”
- “Interrupt”
- “Run in the background”
- “ctrl b”
- “Bash(pnpm check)”
- “└ @sigo/mobile:test: 214 passed”
- “@sigo/desktop:test: running”
- “Running the full check…”
- “(1m 12s · esc to interrupt)”
- “Shown as in the terminal”
- “This version of Claude Code is newer than Sigo knows. You can answer and write here as always.”
- “❯ Wrap up SIGO-13: merge what is left, run check, then tick acceptance.”
- “SIGO-22 is merged into feat/sigo-13 as 5a993123.”
- “└ 412 passed”
- “All four sub-tickets are merged and check passes.”
- “Android was only tested up to the pairing page.”
- “✻ Worked for 4m 12s”
- “shows this”
- “The screen of”
