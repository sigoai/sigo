<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace · No access (DeskWorkspaceNoAccess)

- Source: [DeskWorkspaceNoAccess.dc.html](../DeskWorkspaceNoAccess.dc.html)
- Source hash: `sha256:9a3f69c6b40d6a7a`
- Page title: Desktop · No access to a Workspace
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | request / pending / notSent / removed / missing / offline | "request" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=removed | desktop | implemented | 0 |
| platform=desktop, state=request / pending | desktop | implemented | 0 |
| platform=web, state=removed | web | implemented | 0 |
| platform=web, state=request / pending | web | implemented | 0 |
| platform=desktop, state=notSent | desktop | not-started | 0 |
| platform=web, state=notSent | web | not-started | 0 |
| platform=desktop, state=missing / offline | desktop | not-started | 0 |
| platform=web, state=missing / offline | web | implemented | 0 |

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
| platform=desktop, state=notSent | dark | `DeskWorkspaceNoAccess/platform-desktop__state-notSent.dark.png` |
| platform=desktop, state=notSent | light | `DeskWorkspaceNoAccess/platform-desktop__state-notSent.light.png` |
| platform=web, state=notSent | dark | `DeskWorkspaceNoAccess/platform-web__state-notSent.dark.png` |
| platform=web, state=notSent | light | `DeskWorkspaceNoAccess/platform-web__state-notSent.light.png` |
| platform=desktop, state=missing | dark | `DeskWorkspaceNoAccess/platform-desktop__state-missing.dark.png` |
| platform=desktop, state=missing | light | `DeskWorkspaceNoAccess/platform-desktop__state-missing.light.png` |
| platform=desktop, state=offline | dark | `DeskWorkspaceNoAccess/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskWorkspaceNoAccess/platform-desktop__state-offline.light.png` |
| platform=web, state=missing | dark | `DeskWorkspaceNoAccess/platform-web__state-missing.dark.png` |
| platform=web, state=missing | light | `DeskWorkspaceNoAccess/platform-web__state-missing.light.png` |
| platform=web, state=offline | dark | `DeskWorkspaceNoAccess/platform-web__state-offline.dark.png` |
| platform=web, state=offline | light | `DeskWorkspaceNoAccess/platform-web__state-offline.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, workspaces=shared, workspaces-active=true)

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-card`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“{{place}}”
  - header
    - svg
    - “{{place}}”
  - section
    - h1 “{{title}}”
    - p “{{body}}”
    - if `{{problem}}`
      - p role=“alert” “{{problem}}”
    - button type=“button” “{{action}}”
    - if `{{account}}`
      - p
        - “You are zio@example.com.”
        - button type=“button” “Use another account”

## Copy

### Template

- “You are zio@example.com.”
- “Use another account”

### Script (default data and state-switched copy)

- “Workspace”
- “You cannot open this yet”
- “It belongs to a Workspace you are not in. Ask to join, and someone there will answer.”
- “Ask to join”
- “Not sent. You are offline.”
- “You asked to join”
- “This opens as soon as someone lets you in. You get an email too.”
- “Take it back”
- “This Workspace does not exist”
- “Check the address or choose one of your Workspaces.”
- “Go to Workspaces”
- “Connect to open this Workspace”
- “This computer has no copy of this Workspace. Connect to the internet and try again.”
- “Payments”
- “You are no longer in Payments”
- “What you wrote there stays. Ask its Owner if you think this is a mistake.”
