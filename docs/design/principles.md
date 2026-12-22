# Design principles

Principles only. This file does not list concrete values such as colors or sizes. Those live in the [Foundations](./Foundations.dc.html) board (which draws the rules of `packages/design-tokens`) and in each [design decision](./decisions/README.md). What holds now for a topic is in the [rules](./rules/README.md); the [checklist](./checklist.md) turns these principles into questions for one screen.

- Pursue an excellent user experience and visual experience; the interface should feel modern.
- Desktop / Web: card style, kept as simple as possible; the shell follows Linear's restrained style.
- One main line: hand it off, let it run on any computer, answer when called, look at the result, next ([0169](./decisions/0169-one-main-line-and-home.md)). Every screen serves one step and leads to the next; what serves none stays off the main path.
- Mobile: combine card style with iOS 27 guidelines as closely as possible (Android follows Material 3).
- All boards use only values from the Foundations board (colors, type scale, corner radii, elevation, spacing). New values go into design-tokens first, then into the boards. Tokens marked "added / adjusted / deprecated" in the Foundations board come from the pane-card proposal and have not yet landed in code.
