<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ModelNeededCard model needed card (ModelNeededCard)

- Source: [ModelNeededCard.dc.html](../ModelNeededCard.dc.html)
- Source hash: `sha256:8951a2ec32b6c20a`
- Page title: Component · Model needed card
- Group: Shared components
- Preview size: 680 × 130
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | noAgent / notInstalled / installing / signIn / limitReached | "noAgent" |
| `bot` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=notInstalled / signIn / limitReached | desktop | partial | 0 |
| kind=noAgent / installing | desktop | not-started | 0 |

State screenshots (run `pnpm design:render ModelNeededCard` into `docs/design/export/ModelNeededCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=notInstalled | dark | `ModelNeededCard/kind-notInstalled.dark.png` |
| kind=notInstalled | light | `ModelNeededCard/kind-notInstalled.light.png` |
| kind=signIn | dark | `ModelNeededCard/kind-signIn.dark.png` |
| kind=signIn | light | `ModelNeededCard/kind-signIn.light.png` |
| kind=limitReached | dark | `ModelNeededCard/kind-limitReached.dark.png` |
| kind=limitReached | light | `ModelNeededCard/kind-limitReached.light.png` |
| kind=noAgent | dark | `ModelNeededCard/kind-noAgent.dark.png` |
| kind=noAgent | light | `ModelNeededCard/kind-noAgent.light.png` |
| kind=installing | dark | `ModelNeededCard/kind-installing.dark.png` |
| kind=installing | light | `ModelNeededCard/kind-installing.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--radius-capsule`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section role=“status” aria-label=“{{title}}”
  - p “{{title}}”
  - p “{{body}}”
  - each `{{buttons}}` as `b`
    - button type=“button”
      - if `{{b.busy}}` “⠹”
      - “{{b.text}}”

## Copy

### Template

- “⠹”

### Script (default data and state-switched copy)

- “Iris”
- “needs an agent to work with”
- “Sign in with a Claude, ChatGPT or Google plan you already have.”
- “Choose an agent”
- “Codex is not on the Cloud computer yet”
- “Installing it takes about a minute.”
- “Install Codex”
- “Use another agent”
- “Installing Codex on the Cloud computer”
- “goes on by itself when it is done.”
- “Installing…”
- “Codex signed you out”
- “goes on as soon as you sign in again.”
- “Sign in”
- “Your ChatGPT plan is used up until 14:30”
- “goes on then by itself.”
