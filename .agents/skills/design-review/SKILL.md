---
name: design-review
description: Use before delivering Web or Mobile UI, component, or token changes to prove the implementation matches the design board with no visual or accessibility regressions. Runs Gallery visual regression and axe checks, generates same-size/same-state side-by-side comparison PNGs against rendered board PNGs, and records structured review evidence. Use `design-board` to edit boards and `design-system` to edit tokens or components.
---

# Design Review: Pre-Delivery Visual Evidence

The final gate of the design harness. Automated Gallery Playwright tests catch unintended snapshot and axe regressions; this skill verifies **whether the implementation actually matches the design board**. Board PNGs are rendered from `.dc.html` source via `pnpm design:render`, and side-by-side comparison PNGs include a pixel-diff column and diff percentage as a visual aid for human and agent review.

## 1. Scope Affected Boards

First go through the [experience checklist](../../../docs/design/checklist.md) with the running screen: a screen that matches a board with a gap still has the gap. Report a missing state or a rule broken by the board itself as a board problem, before comparing pixels.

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

### Conformance report

`pnpm design:conformance [Board...] [--json] [--record] [--platform web,desktop] [--out dir] [--shots dir] [--gallery-origin URL] [--simulator UDID|name] [--metro-port port]` runs the same comparison headlessly for every manifest state that has an implementation `target` and a `fixture`, and writes `report.json` plus `<Board>/<state>.<theme>.{board,implementation,diff,compare}.png` under `--out` (default `.scratch/design-conformance`). `compare.png` is board, implementation, diff left to right. Each state ends as `pass`, `over-threshold`, `missing-implementation` (no screenshot source for the fixture kind yet, or the Gallery has no matching block; not a failure), or `exception`. It reports only and always exits 0.

- **Screenshot sources** are picked by fixture kind (`tooling/design/src/conformance-sources.ts`, one line per source):
  - `gallery:` -- the Gallery is built (needs `pnpm turbo run build --filter=@sigo/web^...` once) and each board state is matched to the `data-gallery-state` block whose `axis=value` code agrees with it; the union of the block's demo children is captured at 2x.
  - `e2e:` -- the design shot store (`--shots`, default `$SIGO_DESIGN_SHOTS` or `.scratch/design-shots`). The Playwright case records a state with `recordDesignShot(page | locator, { board, state, theme })` from `tooling/tests/design-shot.ts`; it is a no-op unless `SIGO_DESIGN_SHOTS` is set, so run e.g. `SIGO_DESIGN_SHOTS=$PWD/.scratch/design-shots pnpm test:e2e tooling/tests/personal-access-tokens.spec.ts` first.
  - `manual:verify-web` / `manual:verify-desktop` -- the same store, filled from the live workbench (`pnpm design:capture` records its DeskShell shots there).
  - `mobile-gallery:` (iOS/iPad records) -- a booted iOS simulator with a dev build of this checkout (`pnpm --filter @sigo/mobile ios --device <UDID>`, see `verify-mobile`) and Metro serving it. Capture is opt-in because it relaunches the app: pass `--simulator <UDID|name>` (without it, including in `check:affected`, these states are missing), plus `--metro-port <port>` when Metro is not on the build's port. For each state the app is relaunched with `-SigoGalleryCapture sigo://dev/gallery/capture?component=...&state=...&scheme=...&width=...` (a launch argument, so no "Open in Sigo?" prompt), which shows only the mobile Gallery state whose label agrees with the board state, centred at the board width (clamped to the screen); the settled screenshot is cropped and scaled to 2x. Without `--simulator`, a booted simulator, the dev build or Metro, when the mobile Gallery has no matching state, or for Android-only records, states are missing with the reason. Start Metro without `CI=1`, which turns off file watching and serves stale code.
  - `manual:verify-mobile` has no source yet and is reported missing; native-only surfaces (Lock Screen Live Activity, Dynamic Island) are registered as exceptions.
- **Cropping**: board renders carry the board padding and Gallery captures carry the Gallery frame, so both images are cropped to their content box (background and frame rings peeled off) before the diff; `diff.crop` in the report holds the boxes.
- **CI**: the `design-conformance` job in `.github/workflows/ci.yml` runs `--platform web,desktop` on every code change and uploads the `design-conformance` artifact (report plus images). Fixture E2E shards upload their recorded shots as `design-shots-<shard>`, which the job merges when the full tier ran them. The job is report-only and outside `ci-ok`.
- **Thresholds**: a state is over threshold when more than the threshold share of pixels differ (per-channel tolerance 24/255; area only one image covers counts as different). Default 2%; replace it globally with `"conformance": { "threshold": 0.05 }` at the top of `docs/design/manifest.json`, or per record with `"conformance": { "threshold": 0.1 }`.
- **Exceptions**: an entry in a record's `exceptions` (`{ "state": {...}, "what": "...", "reason": "...", "ticket"?: "SIGO-<n>" }`) skips the board states it covers and reports them as exceptions with the reason. `design:check` rejects exceptions without a reason or naming a state the board (or the record) does not have. `legacyDeviations` (notes migrated from the old hand-written deviations) never skip states; they are dropped by `pnpm design:generate` at the record's first conformance result.
- **Status**: `--record` writes the compared outcomes (pass / over threshold) of the boards it ran into `docs/design/conformance-results.json`; `pnpm design:generate` then computes each record's `status` (implemented when every state outside its exceptions passes, partial otherwise). Records without any compared state keep their hand-maintained status. `--record` cannot be combined with `--platform`, since the record is replaced board by board.

Interpret the diff column: large red blocks indicate layout or structural mismatches to explain or fix; thin outlines along text edges are typically font rasterization or sample-data differences. Record the diff percentage so iterations can track convergence.

Inspect every comparison image and assign a verdict:

- **Match**: structure, hierarchy, copy, state presentation, and color semantics match the board.
- **Exception**: the implementation deliberately differs: register it under the record's `exceptions` in `docs/design/manifest.json` (what differs, the reason, the board state it covers, a ticket when there is follow-up), and run `pnpm design:generate`.
- **Fix**: implementation defect—fix and re-run from Step 2.

## 5. Evidence

Include in your PR description, report, or verification notes:

- Gallery command and results (passed count, baseline changes, axe known-violation changes).
- Comparison table (board, state, theme, comparison PNG path, diff percentage, verdict).
- Unverified platforms and missing prerequisites.
