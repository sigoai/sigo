<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatComposer chat composer (ChatComposer)

- Source: [ChatComposer.dc.html](../ChatComposer.dc.html)
- Source hash: `sha256:d6103535428bdb4f`
- Page title: Component · Chat composer
- Group: Shared components
- Preview size: 640 × 380
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | idle / plus / typing / mention / image / command / skill / usage | "idle" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=idle | desktop | implemented | 0 |
| state=mention | desktop | implemented | 0 |
| state=typing | desktop | implemented | 0 |
| state=image | desktop | implemented | 0 |
| state=idle | web | implemented | 0 |
| state=mention | web | implemented | 0 |
| state=typing | web | implemented | 0 |
| state=image | web | implemented | 0 |
| state=command / skill | desktop | not-started | 0 |
| state=command / skill | web | not-started | 0 |
| state=usage | desktop | implemented | 0 |
| state=usage | web | implemented | 0 |
| state=plus | desktop | implemented | 0 |
| state=plus | web | implemented | 0 |

State screenshots (run `pnpm design:render ChatComposer` into `docs/design/export/ChatComposer/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=idle | dark | `ChatComposer/state-idle.dark.png` |
| state=idle | light | `ChatComposer/state-idle.light.png` |
| state=mention | dark | `ChatComposer/state-mention.dark.png` |
| state=mention | light | `ChatComposer/state-mention.light.png` |
| state=typing | dark | `ChatComposer/state-typing.dark.png` |
| state=typing | light | `ChatComposer/state-typing.light.png` |
| state=image | dark | `ChatComposer/state-image.dark.png` |
| state=image | light | `ChatComposer/state-image.light.png` |
| state=command | dark | `ChatComposer/state-command.dark.png` |
| state=command | light | `ChatComposer/state-command.light.png` |
| state=skill | dark | `ChatComposer/state-skill.dark.png` |
| state=skill | light | `ChatComposer/state-skill.light.png` |
| state=usage | dark | `ChatComposer/state-usage.dark.png` |
| state=usage | light | `ChatComposer/state-usage.light.png` |
| state=plus | dark | `ChatComposer/state-plus.dark.png` |
| state=plus | light | `ChatComposer/state-plus.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-composer`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isMention}}`
  - div role=“listbox” aria-label=“Files matching chat-”
    - each `{{files}}` as `f`
      - div role=“option” aria-selected=“{{f.selected}}”
        - svg
        - “chat-{{f.rest}}”
        - “{{f.dir}}”
  - div role=“separator”
  - “↑↓ Select · ⏎ Insert · esc Close”
- if `{{isPlus}}`
  - div role=“menu” aria-label=“Add image or file”
    - div role=“menuitem”
      - svg
      - “Attach image…”
    - div role=“menuitem”
      - svg
      - “Reference a file”
      - “@”
- if `{{hasMenu}}`
  - div role=“listbox” aria-label=“{{menu.label}}”
    - each `{{menu.items}}` as `c`
      - div role=“option” aria-selected=“{{c.selected}}”
        - “{{c.name}}”
        - “{{c.description}}”
        - if `{{c.terminal}}`
          - svg role=“img” aria-label=“Opens in Terminal”
  - div role=“separator”
  - “{{menu.hint}}”
- if `{{isUsage}}`
  - div role=“tooltip”
    - “Usage”
    - “Updated 2 min ago”
    - each `{{windows}}` as `w`
      - “{{w.name}}”
      - “{{w.used}}”
      - “{{w.resets}}”
- if `{{isImage}}`
  - div role=“group” aria-label=“2 images attached”
    - svg role=“img” aria-label=“Pasted image 1, uploading”
    - svg
    - svg role=“img” aria-label=“Pasted image 2”
    - button aria-label=“Remove image 2” type=“button”
      - svg
- button aria-label=“Add image or file” aria-expanded=“{{plusOpen}}” type=“button”
  - svg
- if `{{isIdle}}`
  - label
    - “Message {{agentName}}”
    - textarea placeholder=“Message {{agentName}}”
- if `{{isTyping}}`
  - div role=“textbox” aria-label=“Message {{agentName}}”
    - “Keep the failed dot in danger.”
    - “Interrupted rows use the hollow idle ring, and both say why at the end of the summary.”
    - “Then run pnpm check and tell me what still fails.”
- if `{{isMention}}`
  - div role=“combobox” aria-label=“Message {{agentName}}” aria-expanded=“true”
    - “Compare”
    - “@chat-”
- if `{{hasMenu}}`
  - div role=“combobox” aria-label=“Message {{agentName}}” aria-expanded=“true” “{{menu.typed}}”
- if `{{isImage}}`
  - div role=“textbox” aria-label=“Message {{agentName}}”
    - “Fix the clipping in”
    - svg
    - “chat-thread.tsx”
    - “, see screenshots”
- button aria-label=“Send” type=“button” title=“Send (⏎) · New line (⇧⏎)”
  - svg
- div role=“group” aria-label=“{{agentName}} settings”
  - each `{{controls}}` as `c`
    - button aria-label=“{{c.aria}}” aria-expanded=“false” type=“button” title=“{{c.title}}”
      - “{{c.label}}”
      - svg
- span role=“status” “{{status}}”
- button aria-label=“Usage: 5-hour 34%, weekly 12%” type=“button”
  - svg

## Copy

### Template

- “Files matching chat-”
- “chat-{{f.rest}}”
- “↑↓ Select · ⏎ Insert · esc Close”
- “Add image or file”
- “Attach image…”
- “Reference a file”
- “@”
- “Opens in Terminal”
- “Usage”
- “Updated 2 min ago”
- “2 images attached”
- “Pasted image 1, uploading”
- “Pasted image 2”
- “Remove image 2”
- “Message {{agentName}}”
- “Keep the failed dot in danger.”
- “Interrupted rows use the hollow idle ring, and both say why at the end of the summary.”
- “Then run pnpm check and tell me what still fails.”
- “Compare”
- “@chat-”
- “Fix the clipping in”
- “chat-thread.tsx”
- “, see screenshots”
- “Send”
- “Send (⏎) · New line (⇧⏎)”
- “{{agentName}} settings”
- “Usage: 5-hour 34%, weekly 12%”

### Script (default data and state-switched copy)

- “Codex commands”
- “↑↓ Select · ⏎ Run · ⇥ Complete · esc Close”
- “choose what model and reasoning effort to use”
- “choose what Codex is allowed to do”
- “review my current changes and find issues”
- “start a new chat during a conversation”
- “create an AGENTS.md file with instructions for Codex”
- “summarize conversation to prevent hitting the context limit”
- “show git diff (including untracked files)”
- “Codex skills matching pl”
- “↑↓ Select · ⏎ Insert · esc Close”
- “Drive a real browser to test and screenshot web pages”
- “Check an implementation plan against the codebase before work starts”
- “Ship the current branch through staging to production”
- “Codex”
- “Claude Code”
- “Model”
- “GPT-6.1 Terra”
- “Effort”
- “Permissions”
- “Default”
- “Opus 5.5”
- “High”
- “Uploading 1 image · sends when it finishes”
- “Resets 3:40 PM”
- “Weekly limit”
- “Resets Mon 9:00 AM”
