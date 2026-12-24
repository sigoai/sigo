<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatBlocks chat message blocks (ChatBlocks)

- Source: [ChatBlocks.dc.html](../ChatBlocks.dc.html)
- Source hash: `sha256:2d113ff53a5c066b`
- Page title: Component · Chat blocks
- Group: Shared components
- Preview size: 640 × 680
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `block` | enum | markdown / attachments / notices / agents / turn | "markdown" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| block=markdown | web | partial | 0 |
| block=markdown | desktop | partial | 0 |
| block=attachments | desktop | partial | 0 |
| block=notices | desktop | partial | 0 |
| block=agents | desktop | partial | 0 |
| block=turn | desktop | partial | 0 |

State screenshots (run `pnpm design:render ChatBlocks` into `docs/design/export/ChatBlocks/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| block=markdown | dark | `ChatBlocks/block-markdown.dark.png` |
| block=markdown | light | `ChatBlocks/block-markdown.light.png` |
| block=attachments | dark | `ChatBlocks/block-attachments.dark.png` |
| block=attachments | light | `ChatBlocks/block-attachments.light.png` |
| block=notices | dark | `ChatBlocks/block-notices.dark.png` |
| block=notices | light | `ChatBlocks/block-notices.light.png` |
| block=agents | dark | `ChatBlocks/block-agents.dark.png` |
| block=agents | light | `ChatBlocks/block-agents.light.png` |
| block=turn | dark | `ChatBlocks/block-turn.dark.png` |
| block=turn | light | `ChatBlocks/block-turn.light.png` |

## Shared components

- **ChatToolRow** (theme={{theme}}, kind=group, bare={{ true }}, words=Read 1 file, edited 1 file)
- **ChatToolRow** (theme={{theme}}, kind=group, bare={{ true }}, words=Read 4 files, searched 6 times)
- **ChatToolRow** (theme={{theme}}, kind=group, bare={{ true }}, words=Read 9 files, edited 2 files, ran 4 commands)

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--radius-bubble`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-float`, `--surface-pane`, `--syntax-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{markdown}}`
  - “Which shortcuts are wrong, and why?”
  - p
    - “Two of 46. The app was changed in”
    - “menus.ts”
    - “and the keymap was not, so the two disagree. The rules for shortcuts are in the”
    - a “keymap guide”
    - “.”
  - h3 “What I changed”
  - ul
    - li
      - “Split left is”
      - “⌘D”
      - “again, as the docs say”
    - li
      - “Open the closed tab again is”
      - “⇧⌘T”
      - “, because ⌘Z belongs to the text field”
  - button aria-label=“Copy code” type=“button” “Copy”
  - pre
    - each `{{source}}` as `g` “{{g.t}}”
  - div role=“table” aria-label=“Shortcuts”
    - each `{{rows}}` as `r`
      - div role=“row”
        - each `{{r.cells}}` as `c`
          - span role=“{{r.role}}” “{{c}}”
  - “Undo and redo keep ⌘Z and ⇧⌘Z in every app.”
- if `{{attachments}}`
  - each `{{pictures}}` as `i`
    - button aria-label=“Open {{i}}” type=“button”
      - svg
  - “The shortcuts are cut off here, in light and in dark. It comes from”
  - “keymap-settings.tsx”
  - component **ChatToolRow**
  - p “The column was as wide as the shortest shortcut. It is as wide as the longest one now:”
  - button aria-label=“Open the new picture” type=“button”
    - svg
- if `{{notices}}`
  - p “Two shortcuts differ from the keymap. I am changing the app to match it.”
  - each `{{happened}}` as `n`
    - “{{n.text}}”
    - “{{n.more}}”
    - if `{{n.opens}}`
      - svg
  - “/cost”
  - pre “Total cost $1.84 Total duration 41m 3s Total code changes 38 lines added, 12 lines removed”
- if `{{agents}}`
  - p “I am checking the docs and the app at the same time.”
  - each `{{helpers}}` as `a`
    - button aria-expanded=“{{a.open}}” type=“button”
      - “{{a.name}}”
      - “{{a.task}}”
      - “{{a.state}}”
      - if `{{a.runs}}` “⠹”
      - svg
    - if `{{a.found}}`
      - component **ChatToolRow**
      - “{{a.found}}”
  - p “The docs and the keymap agree. Only the app is different, so I am changing the app.”
- if `{{turn}}`
  - “Check every terminal shortcut against the keymap and fix what is wrong.”
  - “8:29”
  - button type=“button” “Copy”
  - button type=“button” “Edit”
  - p “I am comparing the menu, the settings page and the docs.”
  - component **ChatToolRow**
  - p “Two wrong shortcuts are fixed: split left, and reopen closed tab. The other 44 already matched the keymap.”
  - “8:41 · worked for 12m”
  - button type=“button” “Copy”

## Copy

### Template

- “Which shortcuts are wrong, and why?”
- “Two of 46. The app was changed in”
- “menus.ts”
- “and the keymap was not, so the two disagree. The rules for shortcuts are in the”
- “keymap guide”
- “.”
- “What I changed”
- “Split left is”
- “⌘D”
- “again, as the docs say”
- “Open the closed tab again is”
- “⇧⌘T”
- “, because ⌘Z belongs to the text field”
- “Copy code”
- “Copy”
- “Shortcuts”
- “Undo and redo keep ⌘Z and ⇧⌘Z in every app.”
- “Open {{i}}”
- “The shortcuts are cut off here, in light and in dark. It comes from”
- “keymap-settings.tsx”
- “The column was as wide as the shortest shortcut. It is as wide as the longest one now:”
- “Open the new picture”
- “Two shortcuts differ from the keymap. I am changing the app to match it.”
- “/cost”
- “Total cost $1.84 Total duration 41m 3s Total code changes 38 lines added, 12 lines removed”
- “I am checking the docs and the app at the same time.”
- “⠹”
- “The docs and the keymap agree. Only the app is different, so I am changing the app.”
- “Check every terminal shortcut against the keymap and fix what is wrong.”
- “8:29”
- “Edit”
- “I am comparing the menu, the settings page and the docs.”
- “Two wrong shortcuts are fixed: split left, and reopen closed tab. The other 44 already matched the keymap.”
- “8:41 · worked for 12m”

### Script (default data and state-switched copy)

- “export const”
- “keymap = {”
- “"cmd+d"”
- “// Undo belongs to the text field”
- “"cmd+shift+t"”
- “as const”
- “Action”
- “Before”
- “Now”
- “Split left”
- “⌘D”
- “Reopen closed tab”
- “⌘Z”
- “⇧⌘T”
- “picture 1”
- “picture 2”
- “The conversation got long, so Claude Code shortened it.”
- “Model changed to Opus 5.5”
- “Claude Code is overloaded.”
- “Trying again in 8s, 2 of 10”
- “Your message was not sent.”
- “A hook found a password in it.”
- “You stopped this turn”
- “Explore”
- “Find every shortcut in the docs”
- “The docs name 46 shortcuts. All of them match the keymap.”
- “Review”
- “Compare the menu with the keymap”
- “Look for shortcuts on the web page”
- “Failed”
