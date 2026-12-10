# Canvas token stylesheets vs. a Design System install (SIGO-578)

Validation record for SIGO-578: can publishing `packages/design-tokens` as a Design System artifact and installing it on the canvas (the Design type's `project/ds/<folder>/` copy plus a `designSystems` record in the canvas index) replace the current token stylesheet flow (re-upload `sigo-*.css`, replace `/_blob/` addresses in boards, hand-edit [canvas-stylesheets.json](./canvas-stylesheets.json))?

**Conclusion: partial replacement. Keep the current stylesheet flow for now.** The install removes the upload and `/_blob/` steps but does not remove the need for a linked stylesheet. Boards still have to link a platform stylesheet for correct light/dark and per-platform values.

## What was tested (2026-12-10)

All artifacts are private test artifacts. The live "Sigo design boards" canvas was not read or changed.

- Design System `Sigo tokens (SIGO-578 test)`: `project/tokens.json` converted from `docs/design-system/tokens.dtcg.json` (94 color tokens, six themes `web-dark`, `web-light`, `ios-dark`, `ios-light`, `android-dark`, `android-light`; radius tokens and font families from `sigo-desk.css`), plus the three generated stylesheets copied as plain files under `project/styles/`.
- Test canvas with the system installed by server-side copy (`{"artifact": <system>, "path": "project/..."}` entries, no uploads) into `project/ds/sigo/` (`tokens.json` and `styles/sigo-{desk,ios,android}.css`), and three copied boards:
  - A: `LimitNotice.dc.html` with `<link rel="stylesheet" href="ds/sigo/styles/sigo-desk.css">` instead of `/_blob/...`.
  - B: `LimitNotice.dc.html` with no stylesheet link.
  - C: `IOSPaywall.dc.html` with `ds/sigo/styles/sigo-ios.css`.
- Control X: a canvas with only board B and only `ds/sigo/tokens.json` installed (no stylesheet files).
- Control Y: a canvas with only board B and no design system.

## Results

| Case                                                         | Renders with tokens                                        | `theme=light` tweak         |
| ------------------------------------------------------------ | ---------------------------------------------------------- | --------------------------- |
| A: install + relative link to `ds/sigo/styles/sigo-desk.css` | Yes                                                        | Switches to light correctly |
| C: install + relative link to `ds/sigo/styles/sigo-ios.css`  | Yes (iOS values)                                           | Not checked                 |
| X: install (`tokens.json` only), no link                     | Yes, but only the first theme (`web-dark`)                 | Stays dark                  |
| Y: no install, no link                                       | No: `var(--...)` unresolved, default serif text, no colors | n/a                         |

Board B on the main test canvas also rendered with colors, and so did the controls: with a design system installed, the canvas runtime injects the first theme of `tokens.json` as unscoped CSS custom properties. The properties panel also names installed tokens (a background showed as a token name instead of a hex value).

## Why this is only a partial replacement

1. **Theme classes do not work without the stylesheet.** Sigo boards switch themes with root classes (`.sd-dark` / `.sd-light`, `.si-*`, `.sa-*`). The values injected from `tokens.json` are not scoped to these classes. Only the first theme applies, so a board's `theme` prop has no effect.
2. **One theme list cannot carry three platforms at once.** Desk, iOS, and Android boards sit on one canvas with different values for the same variable names. `tokens.json` has one flat theme list, so the injected values cannot be correct for every platform at the same time.
3. **`tokens.json` does not carry every board variable.** The Design System format drops `var()`, `color-mix()`, `transparent`, and aliases of missing tokens. In the test conversion, 19 of the 112 variables in `sigo-desk.css` had no `tokens.json` entry: alias tokens such as `fg-on-card` and `line-focus`, the `elevation-*` shadows, and the `font-sans` / `font-mono` stacks. The generated stylesheets carry all of them.
4. **The local renderer does not know the new path.** `pnpm design:render` (`tooling/design/src/render-shots.ts`) maps only `/_blob/<id>` links back to repo stylesheets, and `design:check` validates [canvas-stylesheets.json](./canvas-stylesheets.json). A `ds/sigo/styles/...` link would need renderer and check changes.

## What the install does improve

- Stylesheets come in by server-side copy from the system, so there is no manual upload and no new `/_blob/` id per change.
- Boards can link a stable relative path (`ds/sigo/styles/sigo-desk.css`). A token change becomes "update the system's files, then re-run the install copy" with no board edits.
- The canvas colour pickers and properties panel name Sigo tokens.

## Possible follow-up (not done here)

Adopting the install path would mean: a script that publishes `sigo-*.css` and a converted `tokens.json` to a Sigo Design System artifact; an install step in the canvas publish flow; rewriting the `/_blob/` link in each board to `ds/sigo/styles/sigo-<platform>.css`; teaching `render-shots.ts` and `design:check` the new path; and retiring `canvas-stylesheets.json`. The stylesheet link stays either way. Until that work is scheduled and verified on a test canvas, follow the stylesheet steps in the `design-board` skill.

Test artifacts are private and not linked from the repository: a Design System titled "Sigo tokens (SIGO-578 test)", a test canvas "Sigo DS install test (SIGO-578)", and two control canvases "SIGO-578 control X" and "SIGO-578 control Y". Their links are in the SIGO-578 ticket evidence.
