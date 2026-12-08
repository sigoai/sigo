<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · One by one (DeskQueue)

- Source: [DeskQueue.dc.html](../DeskQueue.dc.html)
- Source hash: `sha256:98397c1e2b05838e`
- Page title: Sigo · Handle one by one
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `step` | enum | chat / terminal / done | "chat" |
| `requestMode` | enum | options / terminal | "options" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| step=chat / terminal / done, requestMode=options / terminal | desktop | not-started | 0 |
| step=chat / terminal / done, requestMode=options / terminal | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskQueue` into `docs/design/export/DeskQueue/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| step=chat, requestMode=options | dark | `DeskQueue/step-chat__requestMode-options.dark.png` |
| step=chat, requestMode=options | light | `DeskQueue/step-chat__requestMode-options.light.png` |
| step=chat, requestMode=terminal | dark | `DeskQueue/step-chat__requestMode-terminal.dark.png` |
| step=chat, requestMode=terminal | light | `DeskQueue/step-chat__requestMode-terminal.light.png` |
| step=terminal, requestMode=options | dark | `DeskQueue/step-terminal__requestMode-options.dark.png` |
| step=terminal, requestMode=options | light | `DeskQueue/step-terminal__requestMode-options.light.png` |
| step=terminal, requestMode=terminal | dark | `DeskQueue/step-terminal__requestMode-terminal.dark.png` |
| step=terminal, requestMode=terminal | light | `DeskQueue/step-terminal__requestMode-terminal.light.png` |
| step=done, requestMode=options | dark | `DeskQueue/step-done__requestMode-options.dark.png` |
| step=done, requestMode=options | light | `DeskQueue/step-done__requestMode-options.light.png` |
| step=done, requestMode=terminal | dark | `DeskQueue/step-done__requestMode-terminal.dark.png` |
| step=done, requestMode=terminal | light | `DeskQueue/step-done__requestMode-terminal.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})
- **PaneCard** (theme={{theme}}, title=SIGO-13 wrap-up, meta=claude · sigo-13 · feat/sigo-13, status=attention, focused={{ true }}, view=chat, chat-available={{ true }}, request-mode={{requestMode}})
- **PaneCard** (theme={{theme}}, title=Database migration, meta=zsh · service-api · vps-tokyo, status=attention, focused={{ true }}, view=terminal, chat-available={{ false }}, lines={{migrateLines}}, footer=Waiting for reply · 2 min, footer-more=, note=Scaled proportionally to the original PTY size, pty-size=120×36)

## Token

`--accent`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-panel`, `--status-attention`, `--status-done`, `--status-done-dim`, `--surface-card`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Handle terminals that need you one by one” aria-modal=“true”
  - header
    - “Handle one by one”
    - div role=“progressbar” aria-label=“Progress”
      - each `{{segs}}` as `g`
    - “{{progressText}}”
    - button type=“button”
      - “Exit”
      - kbd “esc”
  - if `{{isChat}}`
    - component **PaneCard**
  - if `{{isTerminal}}`
    - component **PaneCard**
  - if `{{isDone}}`
    - div role=“status”
      - svg
      - h2 “All done”
      - p “Replied to 3 requests in 2 min. The agents have resumed running.”
      - button type=“button”
        - “Back to workbench”
        - kbd “esc”
  - if `{{hasNext}}`
    - footer
      - “Next”
      - svg
      - “{{nextTitle}}”
      - “{{nextAsk}}”
      - “{{nextElapsed}}”
      - button type=“button”
        - “Skip”
        - kbd “⌘→”
  - if `{{isLast}}`
    - footer “This is the last one; back to the workbench after replying”

## Copy

### Template

- “Handle terminals that need you one by one”
- “Handle one by one”
- “Progress”
- “Exit”
- “esc”
- “SIGO-13 wrap-up”
- “Database migration”
- “All done”
- “Replied to 3 requests in 2 min. The agents have resumed running.”
- “Back to workbench”
- “Next”
- “Skip”
- “⌘→”
- “This is the last one; back to the workbench after replying”

### Script (default data and state-switched copy)

- “$ pnpm db:migrate --env production”
- “Apply 3 migrations to production? (y/N)”
- “Computer slowdown check”
- “Reading powermetrics needs sudo. Continue?”
