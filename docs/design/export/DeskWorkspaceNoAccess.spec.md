<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace · No access (DeskWorkspaceNoAccess)

- Source: [DeskWorkspaceNoAccess.dc.html](../DeskWorkspaceNoAccess.dc.html)
- Source hash: `sha256:8a30be9c4ba7bd40`
- Page title: Desktop · Workspace · No access
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | request / pending / removed | "request" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=removed | desktop | implemented | 0 |
| platform=desktop, state=request / pending | desktop | implemented | 0 |
| platform=web, state=removed | web | implemented | 0 |
| platform=web, state=request / pending | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceNoAccess` into `docs/design/export/DeskWorkspaceNoAccess/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=removed | dark | `DeskWorkspaceNoAccess/platform-desktop__state-removed.dark.png` |
| platform=desktop, state=removed | light | `DeskWorkspaceNoAccess/platform-desktop__state-removed.light.png` |
| platform=desktop, state=request | dark | `DeskWorkspaceNoAccess/platform-desktop__state-request.dark.png` |
| platform=desktop, state=request | light | `DeskWorkspaceNoAccess/platform-desktop__state-request.light.png` |
| platform=desktop, state=pending | dark | `DeskWorkspaceNoAccess/platform-desktop__state-pending.dark.png` |
| platform=desktop, state=pending | light | `DeskWorkspaceNoAccess/platform-desktop__state-pending.light.png` |
| platform=web, state=removed | dark | `DeskWorkspaceNoAccess/platform-web__state-removed.dark.png` |
| platform=web, state=removed | light | `DeskWorkspaceNoAccess/platform-web__state-removed.light.png` |
| platform=web, state=request | dark | `DeskWorkspaceNoAccess/platform-web__state-request.dark.png` |
| platform=web, state=request | light | `DeskWorkspaceNoAccess/platform-web__state-request.light.png` |
| platform=web, state=pending | dark | `DeskWorkspaceNoAccess/platform-web__state-pending.dark.png` |
| platform=web, state=pending | light | `DeskWorkspaceNoAccess/platform-web__state-pending.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--line`, `--line-input`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--surface-card`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“{{mainLabel}}”
  - section
    - if `{{lockGlyph}}`
      - svg
    - if `{{pending}}`
      - svg
    - h1 “{{title}}”
    - if `{{hasHint}}`
      - p “{{hint}}”
    - if `{{request}}`
      - form aria-label=“Request access”
        - label
          - “Message (optional)”
          - span role=“textbox” “Add a note for the people who can invite”
        - button type=“submit” “Request access”
      - p
        - “Signed in as raj@example.com ·”
        - button type=“button” “Switch account”
    - if `{{pending}}`
      - button type=“button” “Withdraw request”
      - p “Signed in as raj@example.com”
    - if `{{removed}}`
      - button type=“button” “Go to Inbox”

## Copy

### Template

- “Request access”
- “Message (optional)”
- “Add a note for the people who can invite”
- “Signed in as raj@example.com ·”
- “Switch account”
- “Withdraw request”
- “Signed in as raj@example.com”
- “Go to Inbox”

### Script (default data and state-switched copy)

- “You need access”
- “Ask to join the Workspace this belongs to. Your request goes to the people who can invite.”
- “Request sent”
- “You'll get access as soon as someone approves it.”
- “You no longer have access to Payments”
- “No access to Payments”
- “No access”
