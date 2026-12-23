---
component: apps/desktop/src/explainer-ready/ExplainerReadyCard.tsx#ExplainerReadyCard
ticket: SIGO-1217
---

# ExplainerReadyCard

The card that says an Explainer is ready, in the terminal that published it (`DeskExplainerReader`, view `ready`).

## Structure

- Absolute layer over the terminal of one pane (`pointerEvents: "box-none"`); the terminal keeps its size.
- Card, 12px from the sides of the pane and at most 653px wide: `“<title>” is ready`, one sentence, `Open` and `Later`, and the 152x96 picture on the right.

## Variants

- With a picture, or with the title set large in its place while there is none.
- Without the picture area in a pane narrower than 460px.

## States

- Below the line with the cursor when it fits there, otherwise above it, and hidden when neither fits. One line on each side of the cursor stays free too.
- Gone after `Open`, after `Later`, or when somebody types in that terminal.

## Props mapping

| Board prop | Component prop            | Notes                                                    |
| ---------- | ------------------------- | -------------------------------------------------------- |
| `ready`    | `SigoExplainerReady` card | Pushed by the Host once for each publication, not stored |
| -          | `keys`                    | Key of `open-ready-explainer`, shown in the focused pane |

## Tokens

- `surface-popover`, `surface-ground`, `fill-primary`, `fill-faint`, `fg`, `fg-muted`, `line`, `line-hair`, `radius-panel`, `radius-row`, `radius-capsule`, `text-title-lg`, `text-body`.

## Accessibility

- `role="status"` named `Explainer ready`; it is announced and never takes the keyboard.

## Do not

- Do not open the Explainer without `Open` or its key, and do not resize the terminal for the card.
