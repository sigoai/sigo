---
name: design-review
description: Use before delivering Web or Mobile UI, component, or token changes to prove the implementation matches the design board with no visual or accessibility regressions. Runs Gallery visual regression and axe checks, generates same-size/same-state side-by-side comparison PNGs against rendered board PNGs, and records structured review evidence. Use `design-board` to edit boards and `design-system` to edit tokens or components.
---

# Design Review: Pre-Delivery Visual Evidence

The final gate of the design harness. Automated Gallery Playwright tests catch unintended snapshot and axe regressions; this skill verifies **whether the implementation actually matches the design board**. Board PNGs are rendered from `.dc.html` source via `pnpm design:render`, and side-by-side comparison PNGs include a pixel-diff column and diff percentage as a visual aid for human and agent review.

## 1. Scope Affected Boards

Identify affected entries in `docs/design/manifest.json` where `target` points to modified routes/components or where modified tokens are referenced in `docs/design/export/<Board>.spec.md`. Generate a review checklist:

```sh
pnpm design:fixtures <Board...> --out .scratch/design-review
```

This writes `plan.md` under `--out`: `gallery:` entries include Gallery URLs and selectors (passing `--gallery-origin` automatically renders board PNGs, captures implementation screenshots, generates side-by-side comparisons, and writes diff percentages into the plan), while `mobile-gallery:`, `e2e:`, and `manual:` entries list manual capture commands or skills. Missing rows indicate missing manifest entries or fixtures—fill them first.

| Board | State | Theme | Platform | Board PNG | Implementation Source |
| ----- | ----- | ----- | -------- | --------- | --------------------- |

Render missing board PNGs with `pnpm design:render <Board>`. Note that only `enum`/`boolean` props generate component-board PNGs; compare data-driven variants against the page board that displays them (such as `DeskStatePanes`). List any UI changes without a corresponding board explicitly as "No board; follows design decisions and component library."

## 2. Gallery Regression & Axe

```sh
pnpm exec playwright test --config tooling/tests/playwright-gallery.config.ts tooling/tests/gallery.spec.ts
```

- Must be green before continuing. Inspect `test-results/*-diff.png` on failure: if every change is intentional, update baselines (both macOS and Linux) per `design-system`; otherwise fix the regression.
- Never silence new axe regressions by casually adding known violations—only record pre-existing deferred token/component issues with a written reason.
- For mobile component changes, capture light and dark screenshots of `sigo://dev/gallery` on an iOS simulator per `verify-mobile`.

## 3. Capture Implementation Screenshots

Match the board PNG's dimensions (`w × h` from `docs/design/canvas.json` at 2× DPR), state, and theme:

- **Components**: capture `gallery.html?entry=<id>&theme=<theme>` with `--selector` targeting the specific component (for example `'section[data-slot=pane-card]:has([role=alert])'`).
- **Unauthenticated local pages**: pass the URL directly to the side-by-side script.
- **Authenticated, real-core, or device screens**: for `DeskShell` (dark expanded, light expanded, dark collapsed), run `pnpm design:capture --out .scratch/design-review` (requires `hc` and `pnpm build:test`) to capture isolated-core screenshots and generate side-by-side comparisons automatically; for other states or devices, launch per `verify-web`, `verify-desktop`, or `verify-mobile` and save PNGs to the evidence directory.

## 4. Side-by-Side Comparison

`pnpm design:fixtures` runs this automatically for `gallery:` rows; invoke manually when adding extra comparisons:

```sh
node .agents/skills/design-review/side-by-side.mjs \
  --impl <impl.png-or-URL> --board docs/design/export/<Board>/<state>.<theme>.png \
  --out <evidence-dir>/<Board>__<state>.<theme>.compare.png \
  [--size 1440x900 | --selector <css>] [--theme dark]   # required when --impl is a URL
```

The output has three columns—implementation, board, and pixel diff (highlighting pixels whose channel difference exceeds 24/255)—alongside pixel dimensions; the final stdout line reports `Diff: <pct>% (<pixels> pixels)`. If dimensions differ, align the capture size to `canvas.json` (`w × h` at 2×) first; if the board PNG is missing, run `pnpm design:render`.

Interpret the diff column: large red blocks indicate layout or structural mismatches to explain or fix; thin outlines along text edges are typically font rasterization or sample-data differences. Record the diff percentage so iterations can track convergence.

Inspect every comparison image and assign a verdict:

- **Match**: structure, hierarchy, copy, state presentation, and color semantics match the board.
- **Deviation**: document what differs and why, record it under `deviations` in `docs/design/manifest.json`, and run `pnpm design:generate`.
- **Fix**: implementation defect—fix and re-run from Step 2.

## 5. Evidence

Include in your PR description, report, or verification notes:

- Gallery command and results (passed count, baseline changes, axe known-violation changes).
- Comparison table (board, state, theme, comparison PNG path, diff percentage, verdict).
- Unverified platforms and missing prerequisites.
