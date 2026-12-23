---
id: 0179
title: "Gray text on Desktop and Web keeps 4.5:1 where it is used, also on raised and highlighted surfaces"
group: Visual (decided 2026-12-23)
date: 2026-12-23
---

# 0179 Gray text on Desktop and Web keeps 4.5:1 where it is used, also on raised and highlighted surfaces

> 2026-12-23. Agreed by the owner after a contrast scan of every board state.

## Background

[0171](./0171-dark-raised-surfaces-and-brand-black.md) made raised surfaces in dark lighter than the page. The two gray text colors kept their values, so the gray text that sits on those surfaces lost contrast. A scan of every state in dark found 103 places on 37 boards below 4.5:1: placeholders in dialogs (4.37), the highlighted row of the palette (3.94), the computer on Home (3.89) and the note of a highlighted menu row (3.44). In light, the lightest gray was 4.34 on a hovered sidebar row.

## Decision

| Token       | Theme | Before    | Now       |
| ----------- | ----- | --------- | --------- |
| `fg-muted`  | dark  | `#A1A1AA` | `#A9A9B2` |
| `fg-subtle` | dark  | `#92929C` | `#9E9EA8` |
| `fg-subtle` | light | `#696A73` | `#66676F` |

- A note or a shortcut on a highlighted menu row (`fill-strong`) is `fg-muted`, not `fg-subtle`.
- Only Desktop and Web change. The phone already uses `fg` and `fg-muted` only (rule T13).

## Consequences

- The two grays are closer to each other in dark. Size, weight and place still tell a label from a note.
- The app takes the new values from the tokens. Its menus were not changed: whether the note of a highlighted row uses `fg-muted` there has to be checked.
- Red text on a faint fill in light (4.44 to 4.47), the explanation inside a phone answer button (4.49) and the white label of the red button on iOS in dark (3.4, the system red) are left as they are.
- A terminal that lost its connection stays dimmed on purpose, below 4.5:1.
