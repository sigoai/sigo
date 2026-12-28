<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer Workspace (DeskExplainerWorkspace)

- Source: [DeskExplainerWorkspace.dc.html](../DeskExplainerWorkspace.dc.html)
- Source hash: `sha256:ba17dfaaf57ab68b`
- Page title: Desktop · Explainers in a Workspace
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | mention-picker / mention-share / mention-preview / mention-private / mention-task / workspace-copy / copy-menu / no-longer-shared | "mention-preview" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=no-longer-shared | desktop | partial | 1 |
| view=mention-picker / mention-share / mention-preview / mention-private / mention-task | desktop | partial | 1 |
| view=no-longer-shared | web | partial | 1 |
| view=mention-picker / mention-share / mention-preview / mention-private / mention-task | web | partial | 1 |
| view=workspace-copy / copy-menu | desktop | partial | 0 |
| view=workspace-copy / copy-menu | web | partial | 0 |

State screenshots (run `pnpm design:render DeskExplainerWorkspace` into `docs/design/export/DeskExplainerWorkspace/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=no-longer-shared | dark | `DeskExplainerWorkspace/view-no-longer-shared.dark.png` |
| view=no-longer-shared | light | `DeskExplainerWorkspace/view-no-longer-shared.light.png` |
| view=mention-picker | dark | `DeskExplainerWorkspace/view-mention-picker.dark.png` |
| view=mention-picker | light | `DeskExplainerWorkspace/view-mention-picker.light.png` |
| view=mention-share | dark | `DeskExplainerWorkspace/view-mention-share.dark.png` |
| view=mention-share | light | `DeskExplainerWorkspace/view-mention-share.light.png` |
| view=mention-preview | dark | `DeskExplainerWorkspace/view-mention-preview.dark.png` |
| view=mention-preview | light | `DeskExplainerWorkspace/view-mention-preview.light.png` |
| view=mention-private | dark | `DeskExplainerWorkspace/view-mention-private.dark.png` |
| view=mention-private | light | `DeskExplainerWorkspace/view-mention-private.light.png` |
| view=mention-task | dark | `DeskExplainerWorkspace/view-mention-task.dark.png` |
| view=mention-task | light | `DeskExplainerWorkspace/view-mention-task.light.png` |
| view=workspace-copy | dark | `DeskExplainerWorkspace/view-workspace-copy.dark.png` |
| view=workspace-copy | light | `DeskExplainerWorkspace/view-workspace-copy.light.png` |
| view=copy-menu | dark | `DeskExplainerWorkspace/view-copy-menu.dark.png` |
| view=copy-menu | light | `DeskExplainerWorkspace/view-copy-menu.light.png` |

## Shared components

- **DeskExplainerReader** (theme={{theme}}, view=member, copy={{copy}}, gone={{gone}}, count={{count}})
- **DeskShell** (theme={{theme}}, focus=none, explainer-entry=available, workspaces=shared, workspaces-active=true, workspace-page={{tab}})
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter=K, size=18)
- **DeskWorkspaceBar** (theme={{theme}}, tab={{tab}}, explainer-tab=available, primary=false)
- **ExplainerPage** (theme={{theme}})

## Token

`--accent`, `--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--label-yellow`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{reader}}`
  - component **DeskExplainerReader**
- if `{{copyMenu}}`
  - div role=“menu” aria-label=“More”
    - button role=“menuitem” type=“button”
      - svg
      - “Find in the page”
      - “⌘F”
    - button role=“menuitem” type=“button”
      - svg
      - “Copy link”
    - button role=“menuitem” type=“button”
      - svg
      - “Add to a Project…”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - svg
      - “Remove from Payments…”
- if `{{doc}}`
  - component **DeskShell**
  - main aria-label=“{{heading}}”
    - “{{crumb}}”
    - “/”
    - “{{heading}}”
    - “Mei, 4m”
    - button aria-label=“More” type=“button” title=“More”
      - svg
    - article
      - h1 “{{heading}}”
      - if `{{task}}`
        - svg
        - “In progress”
        - component **MarkIcon**
        - “Ken”
        - “Safari checkout”
      - p “On-call needs to answer from a phone. A laptop is not always within reach, and waiting until morning has cost us twice this quarter.”
      - h2 “How it works”
      - p
        - “Before you change anything here, read”
        - if `{{typing}}` “@terminal”
        - if `{{chip}}`
          - a → DeskExplainerReader
            - svg
            - “How a terminal reaches your phone”
        - if `{{locked}}`
          - svg
          - “Private Explainer”
        - if `{{ended}}` “. It covers who sets the size and what happens when a link drops.”
      - h2 “What is left”
      - ul
        - li “Approve a request from the lock screen”
        - li “Show which device is in control”
        - li “Try it on hotel Wi-Fi with the on-call group”
  - component **DeskWorkspaceBar**
  - if `{{typing}}`
    - div role=“listbox” aria-label=“Mention”
      - “Explainers”
      - button role=“option” aria-selected=“true” type=“button”
        - svg
        - “How a terminal reaches your phone”
        - “Only you”
      - “Tasks”
      - button role=“option” aria-selected=“false” type=“button”
        - svg
        - “PAY-81 Terminal link in alerts”
  - if `{{offer}}`
    - section role=“dialog”
      - h2 “Share this page with Payments?”
      - p “Only you can open it. The others see “Private Explainer”.”
      - button type=“button” “Share”
      - button type=“button” “Keep private”
  - if `{{preview}}`
    - a → DeskExplainerReader
      - component **ExplainerPage**
      - “How a terminal reaches your phone”
      - “You, 29m. The code has changed since”

## Copy

### Template

- “More”
- “Find in the page”
- “⌘F”
- “Copy link”
- “Add to a Project…”
- “Remove from Payments…”
- “/”
- “Mei, 4m”
- “In progress”
- “Ken”
- “Safari checkout”
- “On-call needs to answer from a phone. A laptop is not always within reach, and waiting until morning has cost us twice this quarter.”
- “How it works”
- “Before you change anything here, read”
- “@terminal”
- “How a terminal reaches your phone”
- “Private Explainer”
- “. It covers who sets the size and what happens when a link drops.”
- “What is left”
- “Approve a request from the lock screen”
- “Show which device is in control”
- “Try it on hotel Wi-Fi with the on-call group”
- “Mention”
- “Explainers”
- “Only you”
- “Tasks”
- “PAY-81 Terminal link in alerts”
- “Share this page with Payments?”
- “Only you can open it. The others see “Private Explainer”.”
- “Share”
- “Keep private”
- “You, 29m. The code has changed since”

### Script (default data and state-switched copy)

- “PAY-80”
- “Runbooks”
- “Answer an agent from the lock screen”
- “On-call from a phone”
