<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ModelNeededCard model needed card (ModelNeededCard)

- Source: [ModelNeededCard.dc.html](../ModelNeededCard.dc.html)
- Source hash: `sha256:25780177dd3adfc3`
- Page title: Component · Model needed card
- Group: Shared components
- Preview size: 696 × 160
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | noModel / notInstalled / installing / signIn / limitReached / keyRejected / outOfCredit | "noModel" |
| `bot` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=noModel / notInstalled / signIn / limitReached | desktop | implemented | 0 |
| kind=keyRejected / outOfCredit | desktop | partial | 0 |
| kind=keyRejected / outOfCredit | web | partial | 0 |
| kind=installing | desktop | not-started | 0 |

State screenshots (run `pnpm design:render ModelNeededCard` into `docs/design/export/ModelNeededCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=noModel | dark | `ModelNeededCard/kind-noModel.dark.png` |
| kind=noModel | light | `ModelNeededCard/kind-noModel.light.png` |
| kind=notInstalled | dark | `ModelNeededCard/kind-notInstalled.dark.png` |
| kind=notInstalled | light | `ModelNeededCard/kind-notInstalled.light.png` |
| kind=signIn | dark | `ModelNeededCard/kind-signIn.dark.png` |
| kind=signIn | light | `ModelNeededCard/kind-signIn.light.png` |
| kind=limitReached | dark | `ModelNeededCard/kind-limitReached.dark.png` |
| kind=limitReached | light | `ModelNeededCard/kind-limitReached.light.png` |
| kind=keyRejected | dark | `ModelNeededCard/kind-keyRejected.dark.png` |
| kind=keyRejected | light | `ModelNeededCard/kind-keyRejected.light.png` |
| kind=outOfCredit | dark | `ModelNeededCard/kind-outOfCredit.dark.png` |
| kind=outOfCredit | light | `ModelNeededCard/kind-outOfCredit.light.png` |
| kind=installing | dark | `ModelNeededCard/kind-installing.dark.png` |
| kind=installing | light | `ModelNeededCard/kind-installing.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--radius-capsule`, `--radius-card`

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

- “Sentry on-call”
- “Iris”
- “has nothing to think with yet”
- “Use a plan you already pay for, or paste a key.”
- “Choose a model”
- “Codex is not on the Cloud computer yet”
- “needs it to use your ChatGPT plan. Installing takes about a minute.”
- “Install Codex”
- “Use another model”
- “Installing Codex on the Cloud computer”
- “goes on by itself when it is done.”
- “Installing…”
- “Codex signed you out”
- “goes on as soon as you sign in again.”
- “Sign in”
- “Your ChatGPT plan is used up until 14:30”
- “goes on then, or now with another model.”
- “DeepSeek rejected the key”
- “goes on as soon as it has a new one.”
- “Replace key”
- “OpenRouter has no credit left”
- “goes on when you add some there, or now with another model.”
- “Add credit”
