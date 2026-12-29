# Design principles

Principles only. This file does not list concrete values such as colors or sizes. Those live in the [Foundations](./Foundations.dc.html) board (which draws the rules of `packages/design-tokens`) and in each [design decision](./decisions/README.md). What holds now for a topic is in the [rules](./rules/README.md), and the names and numbers all boards share are in the [sample data](./rules/sample-data.md); the [checklist](./checklist.md) turns these principles into questions for one screen.

- Pursue an excellent user experience and visual experience; the interface should feel modern.
- Desktop / Web: card style, kept as simple as possible; the shell follows Linear's restrained style.
- One main line: hand it off, let it run on any computer, answer when called, look at the result, next ([0169](./decisions/0169-one-main-line-and-home.md)). Every screen serves one step and leads to the next; what serves none stays off the main path.
- Mobile: as close to the iOS 27 guidelines as possible (Android follows Material 3). Lists stand on the page; a card is for what is asked, what came out, and settings.
- All boards use only what the Foundations board shows. It is drawn with the tokens themselves; a new value goes into design-tokens first, then into the boards.
- One system: the same thing has the same name, look and place on the desk and on the phone. A difference has to mean something.
