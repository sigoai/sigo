<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer Workspace (DeskExplainerWorkspace)

- Source: [DeskExplainerWorkspace.dc.html](../DeskExplainerWorkspace.dc.html)
- Source hash: `sha256:545471baba43acb4`
- Page title: Desktop / Web - Explainer Workspace sharing and mentions
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `width` | enum | wide / narrow | "wide" |
| `view` | enum | share-private / share-picker / share-selected / share-active / share-no-eligible / stop-sharing / workspace-list / no-longer-shared / workspace-copy / remove-copy / mention-picker / mention-prompt / mention-private / mention-document / mention-task | "share-private" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| width=wide / narrow, view=share-private / share-picker / share-selected / share-active / share-no-eligible / stop-sharing / workspace-list / no-longer-shared / workspace-copy / remove-copy / mention-picker / mention-prompt / mention-private / mention-document / mention-task | desktop | not-started | 0 |
| width=wide / narrow, view=share-private / share-picker / share-selected / share-active / share-no-eligible / stop-sharing / workspace-list / no-longer-shared / workspace-copy / remove-copy / mention-picker / mention-prompt / mention-private / mention-document / mention-task | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskExplainerWorkspace` into `docs/design/export/DeskExplainerWorkspace/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| width=wide, view=share-private | dark | `DeskExplainerWorkspace/width-wide__view-share-private.dark.png` |
| width=wide, view=share-private | light | `DeskExplainerWorkspace/width-wide__view-share-private.light.png` |
| width=wide, view=share-picker | dark | `DeskExplainerWorkspace/width-wide__view-share-picker.dark.png` |
| width=wide, view=share-picker | light | `DeskExplainerWorkspace/width-wide__view-share-picker.light.png` |
| width=wide, view=share-selected | dark | `DeskExplainerWorkspace/width-wide__view-share-selected.dark.png` |
| width=wide, view=share-selected | light | `DeskExplainerWorkspace/width-wide__view-share-selected.light.png` |
| width=wide, view=share-active | dark | `DeskExplainerWorkspace/width-wide__view-share-active.dark.png` |
| width=wide, view=share-active | light | `DeskExplainerWorkspace/width-wide__view-share-active.light.png` |
| width=wide, view=share-no-eligible | dark | `DeskExplainerWorkspace/width-wide__view-share-no-eligible.dark.png` |
| width=wide, view=share-no-eligible | light | `DeskExplainerWorkspace/width-wide__view-share-no-eligible.light.png` |
| width=wide, view=stop-sharing | dark | `DeskExplainerWorkspace/width-wide__view-stop-sharing.dark.png` |
| width=wide, view=stop-sharing | light | `DeskExplainerWorkspace/width-wide__view-stop-sharing.light.png` |
| width=wide, view=workspace-list | dark | `DeskExplainerWorkspace/width-wide__view-workspace-list.dark.png` |
| width=wide, view=workspace-list | light | `DeskExplainerWorkspace/width-wide__view-workspace-list.light.png` |
| width=wide, view=no-longer-shared | dark | `DeskExplainerWorkspace/width-wide__view-no-longer-shared.dark.png` |
| width=wide, view=no-longer-shared | light | `DeskExplainerWorkspace/width-wide__view-no-longer-shared.light.png` |
| width=wide, view=workspace-copy | dark | `DeskExplainerWorkspace/width-wide__view-workspace-copy.dark.png` |
| width=wide, view=workspace-copy | light | `DeskExplainerWorkspace/width-wide__view-workspace-copy.light.png` |
| width=wide, view=remove-copy | dark | `DeskExplainerWorkspace/width-wide__view-remove-copy.dark.png` |
| width=wide, view=remove-copy | light | `DeskExplainerWorkspace/width-wide__view-remove-copy.light.png` |
| width=wide, view=mention-picker | dark | `DeskExplainerWorkspace/width-wide__view-mention-picker.dark.png` |
| width=wide, view=mention-picker | light | `DeskExplainerWorkspace/width-wide__view-mention-picker.light.png` |
| width=wide, view=mention-prompt | dark | `DeskExplainerWorkspace/width-wide__view-mention-prompt.dark.png` |
| width=wide, view=mention-prompt | light | `DeskExplainerWorkspace/width-wide__view-mention-prompt.light.png` |
| width=wide, view=mention-private | dark | `DeskExplainerWorkspace/width-wide__view-mention-private.dark.png` |
| width=wide, view=mention-private | light | `DeskExplainerWorkspace/width-wide__view-mention-private.light.png` |
| width=wide, view=mention-document | dark | `DeskExplainerWorkspace/width-wide__view-mention-document.dark.png` |
| width=wide, view=mention-document | light | `DeskExplainerWorkspace/width-wide__view-mention-document.light.png` |
| width=wide, view=mention-task | dark | `DeskExplainerWorkspace/width-wide__view-mention-task.dark.png` |
| width=wide, view=mention-task | light | `DeskExplainerWorkspace/width-wide__view-mention-task.light.png` |
| width=narrow, view=share-private | dark | `DeskExplainerWorkspace/width-narrow__view-share-private.dark.png` |
| width=narrow, view=share-private | light | `DeskExplainerWorkspace/width-narrow__view-share-private.light.png` |
| width=narrow, view=share-picker | dark | `DeskExplainerWorkspace/width-narrow__view-share-picker.dark.png` |
| width=narrow, view=share-picker | light | `DeskExplainerWorkspace/width-narrow__view-share-picker.light.png` |
| width=narrow, view=share-selected | dark | `DeskExplainerWorkspace/width-narrow__view-share-selected.dark.png` |
| width=narrow, view=share-selected | light | `DeskExplainerWorkspace/width-narrow__view-share-selected.light.png` |
| width=narrow, view=share-active | dark | `DeskExplainerWorkspace/width-narrow__view-share-active.dark.png` |
| width=narrow, view=share-active | light | `DeskExplainerWorkspace/width-narrow__view-share-active.light.png` |
| width=narrow, view=share-no-eligible | dark | `DeskExplainerWorkspace/width-narrow__view-share-no-eligible.dark.png` |
| width=narrow, view=share-no-eligible | light | `DeskExplainerWorkspace/width-narrow__view-share-no-eligible.light.png` |
| width=narrow, view=stop-sharing | dark | `DeskExplainerWorkspace/width-narrow__view-stop-sharing.dark.png` |
| width=narrow, view=stop-sharing | light | `DeskExplainerWorkspace/width-narrow__view-stop-sharing.light.png` |
| width=narrow, view=workspace-list | dark | `DeskExplainerWorkspace/width-narrow__view-workspace-list.dark.png` |
| width=narrow, view=workspace-list | light | `DeskExplainerWorkspace/width-narrow__view-workspace-list.light.png` |
| width=narrow, view=no-longer-shared | dark | `DeskExplainerWorkspace/width-narrow__view-no-longer-shared.dark.png` |
| width=narrow, view=no-longer-shared | light | `DeskExplainerWorkspace/width-narrow__view-no-longer-shared.light.png` |
| width=narrow, view=workspace-copy | dark | `DeskExplainerWorkspace/width-narrow__view-workspace-copy.dark.png` |
| width=narrow, view=workspace-copy | light | `DeskExplainerWorkspace/width-narrow__view-workspace-copy.light.png` |
| width=narrow, view=remove-copy | dark | `DeskExplainerWorkspace/width-narrow__view-remove-copy.dark.png` |
| width=narrow, view=remove-copy | light | `DeskExplainerWorkspace/width-narrow__view-remove-copy.light.png` |
| width=narrow, view=mention-picker | dark | `DeskExplainerWorkspace/width-narrow__view-mention-picker.dark.png` |
| width=narrow, view=mention-picker | light | `DeskExplainerWorkspace/width-narrow__view-mention-picker.light.png` |
| width=narrow, view=mention-prompt | dark | `DeskExplainerWorkspace/width-narrow__view-mention-prompt.dark.png` |
| width=narrow, view=mention-prompt | light | `DeskExplainerWorkspace/width-narrow__view-mention-prompt.light.png` |
| width=narrow, view=mention-private | dark | `DeskExplainerWorkspace/width-narrow__view-mention-private.dark.png` |
| width=narrow, view=mention-private | light | `DeskExplainerWorkspace/width-narrow__view-mention-private.light.png` |
| width=narrow, view=mention-document | dark | `DeskExplainerWorkspace/width-narrow__view-mention-document.dark.png` |
| width=narrow, view=mention-document | light | `DeskExplainerWorkspace/width-narrow__view-mention-document.light.png` |
| width=narrow, view=mention-task | dark | `DeskExplainerWorkspace/width-narrow__view-mention-task.dark.png` |
| width=narrow, view=mention-task | light | `DeskExplainerWorkspace/width-narrow__view-mention-task.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, explainer-entry={{entry}}, workspaces-active={{insideWorkspace}})
- **DeskWorkspaceBar** (theme={{theme}}, explainer-tab=true)

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-on-primary`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-canvas`, `--surface-card`, `--surface-ground`, `--surface-modal`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{wide}}`
  - component **DeskShell**
  - if `{{workspaceList}}`
    - component **DeskWorkspaceBar**
- if `{{narrowTabs}}`
  - nav aria-label=“Payments Workspace”
    - button aria-label=“Switch Workspace” type=“button” “Payments”
    - div role=“tablist” aria-label=“Payments tabs”
      - button role=“tab” aria-selected=“false” type=“button” “Tasks”
      - button role=“tab” aria-selected=“false” type=“button” “Projects”
      - button role=“tab” aria-selected=“false” type=“button” “Documents”
      - button role=“tab” aria-selected=“false” type=“button” “Designs”
      - button role=“tab” aria-selected=“true” type=“button” “Explainers”
- main aria-label=“{{surfaceLabel}}”
  - if `{{reader}}`
    - header
      - if `{{available}}`
        - h1 “How retry works”
        - if `{{versionHistory}}`
          - button aria-label=“Version history, v5” type=“button” “v5”
        - if `{{copy}}` “v5”
        - “{{audience}}”
        - if `{{publicOn}}` “Public: v3”
        - if `{{shareOpen}}`
          - button aria-expanded=“true” type=“button” “Share”
        - if `{{copy}}`
          - button type=“button” “Copy link”
          - if `{{removeCopy}}`
            - button aria-label=“More actions, Remove from Workspace” type=“button” “...”
      - if `{{unavailable}}`
        - h1 “Explainer”
        - “Payments”
    - if `{{copy}}`
      - “Made by Asha Mehta”
      - “Former member”
      - a → DeskExplainerDiscussion “Comments”
    - if `{{available}}`
      - article aria-label=“Explainer content”
        - “Dec 15, 2026”
        - h2 “How retry works”
        - p “A request can time out after the server has already accepted it. A retry uses the same request ID so the server can return the original result without applying the work twice.”
        - figure aria-label=“A timed-out request retries with the same ID”
          - “Send request”
          - “>”
          - “Wait for response”
          - “>”
          - “Retry with the same ID”
    - if `{{unavailable}}`
      - h2 “No longer shared”
      - p “This Explainer is no longer available in Payments.”
      - button type=“button” “Back to Explainers”
    - if `{{shareOpen}}`
      - section role=“dialog”
        - h2 “Share”
        - section
          - h3 “Workspace”
          - if `{{canShare}}`
            - p “Share the latest version with members and Guests.”
            - button aria-expanded=“{{pickerOpen}}” type=“button” “{{choice}}”
            - if `{{hasChoice}}`
              - button type=“button” “Share with Payments”
            - if `{{picker}}`
              - div role=“listbox” aria-label=“Choose a Workspace”
                - button role=“option” aria-selected=“true” type=“button”
                  - “Payments”
                  - “Member”
                - button role=“option” aria-selected=“false” type=“button”
                  - “Infrastructure”
                  - “Owner”
          - if `{{noEligible}}`
            - p “An Owner or Member role is required to share with a Workspace.”
          - if `{{shared}}`
            - p “Payments”
            - p “Members and Guests can read and comment.”
            - button type=“button” “Stop sharing”
        - section
          - h3 “Public link”
          - p “{{publicStatus}}”
          - button type=“button” “{{publicAction}}”
    - if `{{confirm}}`
      - section role=“dialog” aria-modal=“true”
        - h2 “{{confirmTitle}}”
        - p “{{confirmDetails}}”
        - button type=“button” “Cancel”
        - button type=“button” “{{confirmAction}}”
  - if `{{workspaceList}}`
    - h1 “Explainers”
    - ul aria-label=“Explainers shared with Payments”
      - each `{{rows}}` as `row`
        - li
          - a → DeskExplainerWorkspace
            - svg
            - “{{row.title}}”
            - “{{row.detail}}”
            - if `{{row.former}}` “Former member”
            - “{{row.time}}”
  - if `{{mention}}`
    - section
      - p “{{context}}”
      - h1 “{{editorHeading}}”
      - p
        - “For background, see”
        - if `{{typing}}` “@retry”
        - if `{{visibleChip}}`
          - a → DeskExplainerReader
            - svg
            - “How retry works”
          - “.”
        - if `{{privateChip}}`
          - svg
          - “Private Explainer”
          - “.”
      - if `{{typing}}`
        - div role=“listbox” aria-label=“Mention results”
          - p “Explainers”
          - button role=“option” aria-selected=“true” type=“button”
            - “How retry works”
            - “Only you”
      - if `{{prompt}}`
        - section
          - h2 “Share with Payments?”
          - p “Members and Guests currently see a private placeholder. Sharing gives them access to the latest version.”
          - button type=“button” “Keep private”
          - button type=“button” “Share with Payments”

## Copy

### Template

- “Payments Workspace”
- “Switch Workspace”
- “Payments”
- “Payments tabs”
- “Tasks”
- “Projects”
- “Documents”
- “Designs”
- “Explainers”
- “How retry works”
- “Version history, v5”
- “v5”
- “Public: v3”
- “Share”
- “Copy link”
- “More actions, Remove from Workspace”
- “...”
- “Explainer”
- “Made by Asha Mehta”
- “Former member”
- “Comments”
- “Explainer content”
- “Dec 15, 2026”
- “A request can time out after the server has already accepted it. A retry uses the same request ID so the server can return the original result without applying the work twice.”
- “A timed-out request retries with the same ID”
- “Send request”
- “>”
- “Wait for response”
- “Retry with the same ID”
- “No longer shared”
- “This Explainer is no longer available in Payments.”
- “Back to Explainers”
- “Workspace”
- “Share the latest version with members and Guests.”
- “Share with Payments”
- “Choose a Workspace”
- “Member”
- “Infrastructure”
- “Owner”
- “An Owner or Member role is required to share with a Workspace.”
- “Members and Guests can read and comment.”
- “Stop sharing”
- “Public link”
- “Cancel”
- “Explainers shared with Payments”
- “For background, see”
- “@retry”
- “.”
- “Private Explainer”
- “Mention results”
- “Only you”
- “Share with Payments?”
- “Members and Guests currently see a private placeholder. Sharing gives them access to the latest version.”
- “Keep private”

### Script (default data and state-switched copy)

- “Explainer mention”
- “Workspace Explainers”
- “Explainer reader”
- “How retry works”
- “Made by Asha Mehta”
- “Today, 10:42 AM”
- “Handling slow requests”
- “Dec 12”
- “Payments”
- “Only you”
- “Choose a Workspace”
- “Public: v3”
- “Off”
- “Update to v5”
- “Turn on public link”
- “Remove from Payments?”
- “Stop sharing with Payments?”
- “The copy and its comments will be removed from Payments. The original stays with Asha Mehta.”
- “Members and Guests lose access through Payments. The public link stays on v3.”
- “Remove”
- “Stop sharing”
- “Payments / Tasks / PAY-41”
- “Payments / Documents”
- “Define retry behavior”
- “Request lifecycle”
