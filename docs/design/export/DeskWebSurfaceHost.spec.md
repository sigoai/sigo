<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Web surface loading (DeskWebSurfaceHost)

- Source: [DeskWebSurfaceHost.dc.html](../DeskWebSurfaceHost.dc.html)
- Source hash: `sha256:d65e44846deef0ac`
- Page title: Desktop · A page that does not load
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | loading / slow / unreachable / crashed / bundleMissing | "loading" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=loading / slow / unreachable / crashed / bundleMissing | desktop | implemented | 0 |

State screenshots (run `pnpm design:render DeskWebSurfaceHost` into `docs/design/export/DeskWebSurfaceHost/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=loading | dark | `DeskWebSurfaceHost/state-loading.dark.png` |
| state=loading | light | `DeskWebSurfaceHost/state-loading.light.png` |
| state=slow | dark | `DeskWebSurfaceHost/state-slow.dark.png` |
| state=slow | light | `DeskWebSurfaceHost/state-slow.light.png` |
| state=unreachable | dark | `DeskWebSurfaceHost/state-unreachable.dark.png` |
| state=unreachable | light | `DeskWebSurfaceHost/state-unreachable.light.png` |
| state=crashed | dark | `DeskWebSurfaceHost/state-crashed.dark.png` |
| state=crashed | light | `DeskWebSurfaceHost/state-crashed.light.png` |
| state=bundleMissing | dark | `DeskWebSurfaceHost/state-bundleMissing.dark.png` |
| state=bundleMissing | light | `DeskWebSurfaceHost/state-bundleMissing.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, workspaces=shared, workspaces-active=true)

## Token

`--danger`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-card`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“Workspaces”
  - header
    - h1 “Tasks”
    - “Payments”
  - if `{{rows}}`
    - div role=“status” aria-label=“Loading”
      - each `{{rows}}` as `r`
  - if `{{slow}}`
    - div role=“status”
      - “Still loading the Tasks of Payments. The connection is slow.”
      - button type=“button” “Try again”
  - if `{{stop}}`
    - div role=“alert”
      - h2 “{{stop.title}}”
      - p “{{stop.text}}”
      - button type=“button” “{{stop.action}}”

## Copy

### Template

- “Workspaces”
- “Tasks”
- “Payments”
- “Loading”
- “Still loading the Tasks of Payments. The connection is slow.”
- “Try again”

### Script (default data and state-switched copy)

- “Payments cannot be reached”
- “Check your internet connection. The page opens by itself when it is back, and your terminals are not affected.”
- “Try again”
- “This page stopped twice”
- “Your Tasks are saved, and your terminals are not affected.”
- “Open again”
- “A part of Sigo is missing”
- “Install Sigo again to open Workspaces. Your terminals keep running meanwhile.”
- “Install again”
