---
board: Scrollbar
component: apps/desktop/src/ui/Scroll.tsx#Scroll
---

# Scrollbar (Native macOS NSH)

The one scroll bar of the app ([Scrollbar.dc.html](../../../../docs/design/Scrollbar.dc.html), [decision 0195](../../../../docs/design/decisions/0195-files-and-agents-read-at-a-glance.md)). `Scrollbar.setTheme` in `Scroll.tsx` gives it to every `Scroll` and `List`; no list has its own.

## Structure

- A capsule over the content, 6px wide, 2px from the edge of the card or rail that scrolls. It has no track and takes no room.

## Variants

A list that scrolls sideways has the same capsule at its lower edge.

## States

- `state`: shown / hover

At rest it is not there. It comes while the list scrolls and while the pointer is at that edge, and goes a second later.

## Props mapping

| Board    | Code                                  | Notes                                               |
| -------- | ------------------------------------- | --------------------------------------------------- |
| `state`  | `mode: "hover"` and the `group-hover` | Under the pointer it is 8px and grows to the inside |
| `height` | None                                  | From the length of the list                         |

## Tokens

- `fill-scrollbar`, `fill-scrollbar-hover`

## Accessibility

- It is not a stop of Tab; the list has the keys.

## Do not

- Do not put padding between a list and the edge of its card: give the padding to the content (`contentStyle`), or the bar stands in the middle.
- Do not use it for a terminal, whose bar belongs to its history ([decision 0040](../../../../docs/design/decisions/0040-terminal-card-viewport.md)).
