<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Web surface loading (DeskWebSurfaceHost)

- Source: [DeskWebSurfaceHost.dc.html](../DeskWebSurfaceHost.dc.html)
- Source hash: `sha256:d7819a2b285f1477`
- Page title: Desktop · Web surface loading
- Group: Desktop / Web
- Preview size: 1176 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | loading / slow / unreachable / crashed / bundleMissing / originMissing | "loading" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=loading / slow / unreachable / crashed / bundleMissing / originMissing | desktop | implemented | 0 |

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
| state=originMissing | dark | `DeskWebSurfaceHost/state-originMissing.dark.png` |
| state=originMissing | light | `DeskWebSurfaceHost/state-originMissing.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-muted`, `--fill-regular`, `--font-sans`, `--line`, `--radius-inner`, `--radius-row`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Web surface”
  - “Nova”
  - if `{{isLoading}}`
    - div role=“status” aria-label=“Loading Nova”
      - if `{{isSlow}}`
        - “This is taking longer than usual.”
        - button type=“button” “Reload”
  - if `{{isFailed}}`
    - div role=“alert”
      - h1 “{{title}}”
      - p “{{detail}}”
      - if `{{canRetry}}`
        - button type=“button” “Try again”

## Copy

### Template

- “Web surface”
- “Nova”
- “Loading Nova”
- “This is taking longer than usual.”
- “Reload”
- “Try again”

### Script (default data and state-switched copy)

- “Can't load this page”
- “Sigo keeps trying in the background and opens the page when it responds.”
- “This page stopped working”
- “It crashed again after reloading. Your terminals are not affected.”
- “Sigo is missing files”
- “Reinstall Sigo to open this page. Your terminals still work.”
- “This build has no Web app”
- “Start Desktop with pnpm dev:desktop to open this page.”
