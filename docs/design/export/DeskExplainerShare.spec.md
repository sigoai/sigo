<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer share panel (DeskExplainerShare)

- Source: [DeskExplainerShare.dc.html](../DeskExplainerShare.dc.html)
- Source hash: `sha256:60294133a051429f`
- Page title: Desktop / Web - Explainer share panel
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | private / choose-workspace / no-workspace / workspace / public / both / public-behind / copied / link-menu / stop-sharing / turn-off / reset / taken-down | "both" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=private / choose-workspace / no-workspace / workspace / public / both / public-behind / copied / link-menu / stop-sharing / turn-off / reset / taken-down | desktop | partial | 0 |
| view=private / choose-workspace / no-workspace / workspace / public / both / public-behind / copied / link-menu / stop-sharing / turn-off / reset / taken-down | web | partial | 0 |

State screenshots (run `pnpm design:render DeskExplainerShare` into `docs/design/export/DeskExplainerShare/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=private | dark | `DeskExplainerShare/view-private.dark.png` |
| view=private | light | `DeskExplainerShare/view-private.light.png` |
| view=choose-workspace | dark | `DeskExplainerShare/view-choose-workspace.dark.png` |
| view=choose-workspace | light | `DeskExplainerShare/view-choose-workspace.light.png` |
| view=no-workspace | dark | `DeskExplainerShare/view-no-workspace.dark.png` |
| view=no-workspace | light | `DeskExplainerShare/view-no-workspace.light.png` |
| view=workspace | dark | `DeskExplainerShare/view-workspace.dark.png` |
| view=workspace | light | `DeskExplainerShare/view-workspace.light.png` |
| view=public | dark | `DeskExplainerShare/view-public.dark.png` |
| view=public | light | `DeskExplainerShare/view-public.light.png` |
| view=both | dark | `DeskExplainerShare/view-both.dark.png` |
| view=both | light | `DeskExplainerShare/view-both.light.png` |
| view=public-behind | dark | `DeskExplainerShare/view-public-behind.dark.png` |
| view=public-behind | light | `DeskExplainerShare/view-public-behind.light.png` |
| view=copied | dark | `DeskExplainerShare/view-copied.dark.png` |
| view=copied | light | `DeskExplainerShare/view-copied.light.png` |
| view=link-menu | dark | `DeskExplainerShare/view-link-menu.dark.png` |
| view=link-menu | light | `DeskExplainerShare/view-link-menu.light.png` |
| view=stop-sharing | dark | `DeskExplainerShare/view-stop-sharing.dark.png` |
| view=stop-sharing | light | `DeskExplainerShare/view-stop-sharing.light.png` |
| view=turn-off | dark | `DeskExplainerShare/view-turn-off.dark.png` |
| view=turn-off | light | `DeskExplainerShare/view-turn-off.light.png` |
| view=reset | dark | `DeskExplainerShare/view-reset.dark.png` |
| view=reset | light | `DeskExplainerShare/view-reset.light.png` |
| view=taken-down | dark | `DeskExplainerShare/view-taken-down.dark.png` |
| view=taken-down | light | `DeskExplainerShare/view-taken-down.light.png` |

## Shared components

- **DeskExplainerReader** (theme={{theme}}, view=private, share={{open}}, audience={{audience}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-on-tile-2`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-input`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-ground`, `--surface-popover`, `--tile-1`, `--tile-2`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskExplainerReader**
- section role=“dialog”
  - h2 “Share”
  - if `{{inWorkspace}}` “P”
  - if `{{notInWorkspace}}`
    - svg
  - “{{workspace.name}}”
  - “{{workspace.text}}”
  - if `{{workspace.action}}`
    - button aria-expanded=“{{pickerOpen}}” type=“button”
      - “{{workspace.action}}”
      - svg
  - if `{{inWorkspace}}`
    - button role=“switch” aria-label=“Share with Payments” aria-checked=“true” type=“button”
  - if `{{workspaceTools}}`
    - button type=“button”
      - svg
      - “Copy link”
    - button type=“button”
      - svg
      - “Add to Project…”
  - if `{{stopping}}`
    - div role=“alertdialog” aria-label=“Stop sharing with Payments”
      - “Stop sharing with Payments?”
      - “Links in its Tasks and Documents will read “No longer shared”. The public link keeps working.”
      - button type=“button” “Keep sharing”
      - button type=“button” “Stop sharing”
  - div role=“separator”
  - svg
  - “Public link”
  - “{{link.text}}”
  - if `{{link.off}}`
    - button type=“button” “Review and turn on…”
  - if `{{link.on}}`
    - button role=“switch” aria-label=“Public link” aria-checked=“true” type=“button”
  - if `{{link.on}}`
    - “{{link.address}}”
    - button type=“button” “{{link.copy}}”
    - button aria-label=“Public link options” type=“button”
      - svg
    - “{{link.version}}”
    - if `{{link.behind}}`
      - button type=“button” “Review v5…”
  - if `{{turningOff}}`
    - div role=“alertdialog” aria-label=“Turn off public link”
      - “Turn off the public link?”
      - “It stops working for everyone right away. You can turn the same address on again.”
      - button type=“button” “Keep it on”
      - button type=“button” “Turn off”
  - if `{{resetting}}`
    - div role=“alertdialog” aria-label=“Reset public link”
      - “Replace the address?”
      - “The current link stops working right away. The page gets a new address and keeps showing v3.”
      - button type=“button” “Cancel”
      - button type=“button” “Reset link”
  - if `{{takenDown}}`
    - div role=“status”
      - “It was reported. Your page and Payments are not affected.”
      - button type=“button” “Contact us”
- if `{{picker}}`
  - div role=“listbox” aria-label=“Workspaces”
    - button role=“option” aria-selected=“true” type=“button”
      - “P”
      - “Payments”
      - “5 people can read and comment”
      - svg
    - button role=“option” aria-selected=“false” type=“button”
      - “M”
      - “Mobile”
      - “3 people can read and comment”
    - div role=“option”
      - “A”
      - “Acme”
      - “You are a Guest there”
- if `{{linkMenu}}`
  - div role=“menu” aria-label=“Public link options”
    - button role=“menuitem” type=“button”
      - svg
      - “Open public page”
    - button role=“menuitem” type=“button”
      - svg
      - “Reset link…”

## Copy

### Template

- “Share”
- “P”
- “Share with Payments”
- “Copy link”
- “Add to Project…”
- “Stop sharing with Payments”
- “Stop sharing with Payments?”
- “Links in its Tasks and Documents will read “No longer shared”. The public link keeps working.”
- “Keep sharing”
- “Stop sharing”
- “Public link”
- “Review and turn on…”
- “Public link options”
- “Review v5…”
- “Turn off public link”
- “Turn off the public link?”
- “It stops working for everyone right away. You can turn the same address on again.”
- “Keep it on”
- “Turn off”
- “Reset public link”
- “Replace the address?”
- “The current link stops working right away. The page gets a new address and keeps showing v3.”
- “Cancel”
- “Reset link”
- “It was reported. Your page and Payments are not affected.”
- “Contact us”
- “Workspaces”
- “Payments”
- “5 people can read and comment”
- “M”
- “Mobile”
- “3 people can read and comment”
- “A”
- “Acme”
- “You are a Guest there”
- “Open public page”
- “Reset link…”

### Script (default data and state-switched copy)

- “Payments, public”
- “Payments”
- “Public”
- “Only you”
- “Workspace”
- “You need to be an Owner or Member of one”
- “Members can read and comment”
- “Choose”
- “Turned off by Sigo on Dec 15”
- “Anyone with the link can read and forward it”
- “For people outside Sigo”
- “pages.sigo.sh/e/7Kq2fVx9RmTb”
- “Copied”
- “Copy link”
- “xs-icon sm”
- “Shows v3 from Dec 12. v5 is newer.”
- “Shows v5, the latest. New versions wait for your review.”
