<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Several agents on one task (DeskTries)

- Source: [DeskTries.dc.html](../DeskTries.dc.html)
- Source hash: `sha256:e432d1f63b1dfe91`
- Page title: Desktop · Several agents on one task
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | running / asking / failed / ready / kept | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=running / asking | desktop | not-started | 0 |
| state=failed / ready / kept | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskTries` into `docs/design/export/DeskTries/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=running | dark | `DeskTries/state-running.dark.png` |
| state=running | light | `DeskTries/state-running.light.png` |
| state=asking | dark | `DeskTries/state-asking.dark.png` |
| state=asking | light | `DeskTries/state-asking.light.png` |
| state=failed | dark | `DeskTries/state-failed.dark.png` |
| state=failed | light | `DeskTries/state-failed.light.png` |
| state=ready | dark | `DeskTries/state-ready.dark.png` |
| state=ready | light | `DeskTries/state-ready.light.png` |
| state=kept | dark | `DeskTries/state-kept.dark.png` |
| state=kept | light | `DeskTries/state-kept.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, inbox={{inbox}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{kept.who}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{t.who}}, size=20)
- **StateMark** (theme={{theme}}, state=working)

## Token

`--danger`, `--elevation-composer-focus`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-attention`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“{{name}}”
  - header
    - if `{{comparing}}`
      - svg
    - if `{{kept}}`
      - component **MarkIcon**
    - h1 “{{name}}”
    - “sigo”
    - if `{{comparing}}`
      - button type=“button” “{{none}}”
  - if `{{comparing}}`
    - section aria-label=“Results”
      - each `{{facts}}` as `f` “{{f.text}}”
      - each `{{tries}}` as `t`
        - article aria-label=“{{t.name}}” aria-current=“{{t.on}}”
          - header
            - component **MarkIcon**
            - h2 “{{t.name}}”
            - “{{t.time}}”
            - if `{{t.needs}}`
              - span role=“img” aria-label=“Needs you”
            - if `{{t.runs}}`
              - component **StateMark**
          - p “{{t.text}}”
          - if `{{t.facts}}`
            - each `{{t.facts}}` as `f`
              - “{{f.text}}”
              - if `{{f.added}}`
                - “+{{f.added}}”
                - “−{{f.removed}}”
          - if `{{t.tail}}` “{{t.tail}}”
          - if `{{t.about}}`
            - p “{{t.about}}”
          - footer
            - each `{{t.buttons}}` as `b`
              - button type=“button”
                - “{{b.text}}”
                - if `{{b.key}}` “{{b.key}}”
  - if `{{kept}}`
    - section aria-label=“Result”
      - h2 “{{kept.title}}”
      - p “{{kept.text}}”
      - button type=“button” “Open a pull request”
      - button type=“button” “Explain it to me”
  - section aria-label=“Changes”
    - h2 “{{changesOf}}”
    - span role=“tablist” aria-label=“Files”
      - each `{{files}}` as `f`
        - button role=“tab” aria-selected=“{{f.on}}” type=“button”
          - “{{f.name}}”
          - “+{{f.added}}”
          - if `{{f.removed}}` “−{{f.removed}}”
    - each `{{lines}}` as `l`
      - “{{l.n}}”
      - “{{l.sign}}”
      - “{{l.text}}”
  - if `{{kept}}`
    - div role=“status”
      - “Codex is kept”
      - “Claude Code and Antigravity are closed”
      - button type=“button”
        - “Undo”
        - “⌘Z”
      - button aria-label=“Close message” type=“button”
        - svg

## Copy

### Template

- “sigo”
- “Results”
- “Needs you”
- “+{{f.added}}”
- “−{{f.removed}}”
- “Result”
- “Open a pull request”
- “Explain it to me”
- “Changes”
- “Files”
- “Codex is kept”
- “Claude Code and Antigravity are closed”
- “Undo”
- “⌘Z”
- “Close message”

### Script (default data and state-switched copy)

- “Make the sidebar remember which folders are open”
- “Claude Code”
- “1m 12s”
- “The smallest change. The open folders are saved next to the list they belong to.”
- “Still saved”
- “Share one list”
- “Codex”
- “2m 4s”
- “Also covers folders that are gone, with a test for each case.”
- “Cleaned up”
- “Antigravity”
- “1m 48s”
- “Saves the open folders for each computer, so every computer keeps its own.”
- “Keep their own”
- “Writing a test”
- “open-folders.test.ts + forgets a folder that is gone + keeps the order of the list”
- “Changing the sidebar”
- “Sidebar.tsx + const saved = folders.of(computer)”
- “Bring over the folders saved by the old version?”
- “The old version saved them under another name. Starting fresh closes every folder once.”
- “Bring them over”
- “Start fresh”
- “Stopped before it was done”
- “Antigravity has reached its usage limit. It can go on at 14:00, and what it did so far is kept.”
- “Go on at 14:00”
- “Keep this one”
- “Sidebar.tsx”
- “/** The folders that were open, without those that are gone. */”
- “export function loadOpenFolders(known: ReadonlySet<string>): Set<string> {”
- “export function saveOpenFolders(open: ReadonlySet<string>): void {”
- “export function toggle(open: Set<string>, id: string): Set<string> {”
- “export function isOpen(open: ReadonlySet<string>, id: string): boolean {”
- “export function saveOpenFolders(): void {”
- “export function toggle(id: string): void {”
- “export function isOpen(id: string): boolean {”
- “Tests”
- “Size”
- “Deleted folders”
- “Other computers”
- “Stop all”
- “Keep none”
- “Changes by”
- “The sidebar remembers which folders are open”
