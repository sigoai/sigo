<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Navigation (DeskNavigation)

- Source: [DeskNavigation.dc.html](../DeskNavigation.dc.html)
- Source hash: `sha256:437ec34e4eae44d7`
- Page title: Desktop · Navigation
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `place` | enum | bots / terminals / workspaces | "terminals" |
| `state` | enum | normal / folded / tooltip / narrow / narrowList / empty / signedOut / noComputer | "normal" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| place=bots / terminals / workspaces, state=normal / signedOut | desktop | partial | 2 |
| place=terminals, state=folded / tooltip | desktop | partial | 0 |
| place=bots / terminals / workspaces, state=narrow / empty | desktop | not-started | 0 |
| place=terminals, state=narrowList | desktop | not-started | 0 |
| place=bots / terminals / workspaces, state=normal | web | partial | 3 |
| place=bots / terminals / workspaces, state=narrow / empty / signedOut | web | not-started | 0 |
| place=terminals, state=folded / tooltip | web | partial | 0 |
| place=terminals, state=narrowList | web | not-started | 0 |
| place=bots, state=noComputer | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskNavigation` into `docs/design/export/DeskNavigation/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| place=bots, state=normal | dark | `DeskNavigation/place-bots__state-normal.dark.png` |
| place=bots, state=normal | light | `DeskNavigation/place-bots__state-normal.light.png` |
| place=bots, state=signedOut | dark | `DeskNavigation/place-bots__state-signedOut.dark.png` |
| place=bots, state=signedOut | light | `DeskNavigation/place-bots__state-signedOut.light.png` |
| place=terminals, state=normal | dark | `DeskNavigation/place-terminals__state-normal.dark.png` |
| place=terminals, state=normal | light | `DeskNavigation/place-terminals__state-normal.light.png` |
| place=terminals, state=signedOut | dark | `DeskNavigation/place-terminals__state-signedOut.dark.png` |
| place=terminals, state=signedOut | light | `DeskNavigation/place-terminals__state-signedOut.light.png` |
| place=workspaces, state=normal | dark | `DeskNavigation/place-workspaces__state-normal.dark.png` |
| place=workspaces, state=normal | light | `DeskNavigation/place-workspaces__state-normal.light.png` |
| place=workspaces, state=signedOut | dark | `DeskNavigation/place-workspaces__state-signedOut.dark.png` |
| place=workspaces, state=signedOut | light | `DeskNavigation/place-workspaces__state-signedOut.light.png` |
| place=terminals, state=folded | dark | `DeskNavigation/place-terminals__state-folded.dark.png` |
| place=terminals, state=folded | light | `DeskNavigation/place-terminals__state-folded.light.png` |
| place=terminals, state=tooltip | dark | `DeskNavigation/place-terminals__state-tooltip.dark.png` |
| place=terminals, state=tooltip | light | `DeskNavigation/place-terminals__state-tooltip.light.png` |
| place=bots, state=narrow | dark | `DeskNavigation/place-bots__state-narrow.dark.png` |
| place=bots, state=narrow | light | `DeskNavigation/place-bots__state-narrow.light.png` |
| place=bots, state=empty | dark | `DeskNavigation/place-bots__state-empty.dark.png` |
| place=bots, state=empty | light | `DeskNavigation/place-bots__state-empty.light.png` |
| place=terminals, state=narrow | dark | `DeskNavigation/place-terminals__state-narrow.dark.png` |
| place=terminals, state=narrow | light | `DeskNavigation/place-terminals__state-narrow.light.png` |
| place=terminals, state=empty | dark | `DeskNavigation/place-terminals__state-empty.dark.png` |
| place=terminals, state=empty | light | `DeskNavigation/place-terminals__state-empty.light.png` |
| place=workspaces, state=narrow | dark | `DeskNavigation/place-workspaces__state-narrow.dark.png` |
| place=workspaces, state=narrow | light | `DeskNavigation/place-workspaces__state-narrow.light.png` |
| place=workspaces, state=empty | dark | `DeskNavigation/place-workspaces__state-empty.dark.png` |
| place=workspaces, state=empty | light | `DeskNavigation/place-workspaces__state-empty.light.png` |
| place=terminals, state=narrowList | dark | `DeskNavigation/place-terminals__state-narrowList.dark.png` |
| place=terminals, state=narrowList | light | `DeskNavigation/place-terminals__state-narrowList.light.png` |
| place=bots, state=noComputer | dark | `DeskNavigation/place-bots__state-noComputer.dark.png` |
| place=bots, state=noComputer | light | `DeskNavigation/place-bots__state-noComputer.light.png` |

## Shared components

- **DeskBotChat** (theme={{theme}}, state=guardrail, width={{page.width}})
- **DeskBotNew** (theme={{theme}}, state=first, others={{page.first}})
- **DeskShell** (theme={{theme}}, nav={{place}}, platform={{page.platform}}, nav-hover={{page.hover}}, bots={{page.bots}}, workspaces={{page.workspaces}}, width={{page.width}}, sidebar-collapsed={{page.folded}}, sidebar-over={{page.over}}, panes={{page.panes}}, work-empty={{page.empty}})
- **DeskTaskList** (theme={{theme}}, state={{page.tasks}}, width={{page.taskWidth}})

## Token

`--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{page.bot}}`
  - component **DeskBotChat**
- if `{{page.first}}`
  - component **DeskBotNew**
- if `{{page.shell}}`
  - component **DeskShell**
- if `{{page.tasks}}`
  - component **DeskTaskList**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Your Bots work on your computer”
- “Install Sigo on your Mac and sign in there as zio-314. It shows up here by itself.”
- “Download for Mac”
- “One place for your team’s work”
- “Sign in to see your Workspaces.”
- “Sign in”
- “Put your agents to work”
- “A Space is a folder where they keep working after you close Sigo.”
- “New Space”
