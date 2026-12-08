# Design principles

Principles only. This file does not list concrete values such as colors or sizes. Those live in the [Foundations](./Foundations.dc.html) board (which draws the rules of `packages/design-tokens`) and in each [design decision](./decisions/README.md).

- Pursue an excellent user experience and visual experience; the interface should feel modern.
- Desktop / Web: card style, kept as simple as possible; the shell follows Linear's restrained style.
- Mobile: combine card style with iOS 27 guidelines as closely as possible (Android follows Material 3).
- All boards use only values from the Foundations board (colors, type scale, corner radii, elevation, spacing). New values go into design-tokens first, then into the boards. Tokens marked "added / adjusted / deprecated" in the Foundations board come from the pane-card proposal and have not yet landed in code.
