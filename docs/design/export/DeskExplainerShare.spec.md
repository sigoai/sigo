<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer share panel (DeskExplainerShare)

- Source: [DeskExplainerShare.dc.html](../DeskExplainerShare.dc.html)
- Source hash: `sha256:c8932cb28082225d`
- Page title: Desktop · Share an Explainer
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

`--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskExplainerReader**
- if `{{panel}}`
  - section role=“dialog”
    - h2 “Who can read this”
    - “{{workspace.name}}”
    - “{{workspace.text}}”
    - if `{{workspace.choose}}`
      - button type=“button”
        - “Choose”
        - svg
    - if `{{inWorkspace}}`
      - button role=“switch” aria-label=“Payments can read this” aria-checked=“true” type=“button”
    - if `{{inWorkspace}}`
      - button type=“button” “Copy link”
      - button type=“button” “Add to a Project…”
    - “Everyone with the link”
    - “{{link.text}}”
    - if `{{link.off}}`
      - button type=“button” “Turn on…”
    - if `{{takenDown}}`
      - button type=“button” “Contact us”
    - if `{{link.on}}`
      - button role=“switch” aria-label=“Everyone with the link can read this” aria-checked=“true” type=“button”
    - if `{{link.on}}`
      - “pages.sigo.sh/e/7Kq2fVx9RmTb”
      - button type=“button” “{{link.copy}}”
      - button aria-label=“More for the public link” type=“button”
        - svg
    - if `{{link.behind}}`
      - “They see v3. You have v5.”
      - button type=“button” “Review v5…”
- if `{{picker}}`
  - div role=“menu” aria-label=“Workspace”
    - each `{{spaces}}` as `w`
      - button role=“menuitem” type=“button”
        - “{{w.name}}”
        - “{{w.text}}”
- if `{{linkMenu}}`
  - div role=“menu” aria-label=“Public link”
    - button role=“menuitem” type=“button”
      - svg
      - “Open the public page”
    - button role=“menuitem” type=“button”
      - svg
      - “Replace the link…”
- if `{{toast}}`
  - div role=“status”
    - “{{toast}}”
    - button type=“button”
      - “Undo”
      - kbd “⌘Z”
    - button aria-label=“Close message” type=“button”
      - svg
- if `{{replacing}}`
  - section role=“alertdialog” aria-modal=“true”
    - h2 “Replace the public link?”
    - p “The old one stops working now and cannot come back. The new one shows the same page.”
    - button type=“button” “Cancel”
    - button type=“button”
      - “Replace link”
      - kbd “⌘⏎”

## Copy

### Template

- “Who can read this”
- “Choose”
- “Payments can read this”
- “Copy link”
- “Add to a Project…”
- “Everyone with the link”
- “Turn on…”
- “Contact us”
- “Everyone with the link can read this”
- “pages.sigo.sh/e/7Kq2fVx9RmTb”
- “More for the public link”
- “They see v3. You have v5.”
- “Review v5…”
- “Workspace”
- “Public link”
- “Open the public page”
- “Replace the link…”
- “Undo”
- “⌘Z”
- “Close message”
- “Replace the public link?”
- “The old one stops working now and cannot come back. The new one shows the same page.”
- “Cancel”
- “Replace link”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Payments”
- “Public”
- “Only you”
- “Its 6 people can read and comment”
- “A Workspace”
- “You are not a Member of one yet”
- “Its people can read and comment”
- “xs-btn soft”
- “Design Crit”
- “xs-item two”
- “Sigo turned it off on Dec 22 after a report”
- “They can read it and pass it on”
- “Also people who do not use Sigo”
- “Copied”
- “Copy link”
- “Payments can no longer read this page”
- “The public link is off”
