---
name: design-board
description: Use when creating or editing `docs/design/*.dc.html` design boards—covering board structure conventions, `data-props` state matrices, shared component imports, updating `manifest.json`, exporting `spec.md` via `pnpm design:generate`, rendering local state PNGs via `pnpm design:render`, syncing token stylesheets, and calibrating local renders. Use `design-system` for tokens/UI components, `coding-standards` for implementing UI from boards, and `design-review` before delivery.
---

# Design Boards: Authoring & Updating

Design boards (`docs/design/<Board>.dc.html`) are the L3 screen-level source of truth. Two repository artifacts derive from them without requiring any external canvas tool:

1. `docs/design/export/<Board>.spec.md` — generated and committed via `pnpm design:generate`.
2. `docs/design/export/<Board>/<state>.<theme>.png` — rendered locally (gitignored) via `pnpm design:render`.

Board × state × platform implementation mappings live solely in `docs/design/manifest.json`.

## 1. Locate Context

- Find existing boards in [docs/design/README.md](../../../docs/design/README.md) and `docs/design/manifest.json`. When editing an existing board, read its `export/<Board>.spec.md` and run `pnpm design:render <Board>` first.
- Read [docs/design/principles.md](../../../docs/design/principles.md) and relevant entries in [docs/design/decisions/README.md](../../../docs/design/decisions/README.md).
- Confirm product scope/copy trade-offs with the requester; resolve visual details using established principles and decisions. Record new design decisions in `docs/design/decisions/NNNN-*.md` and index them in `decisions/README.md`.

Done when you know which board group this belongs to, which shared components it reuses, and its exact state axes.

## 2. Author `.dc.html` Source

Edit `docs/design/<Board>.dc.html` directly following these conventions:

- **Registration**: add `title`, `w`, `h`, `x`, `y` in `docs/design/canvas.json` under `boards.<file>` (e.g., 1440×900 for Desktop, 390×844 for iPhone, matching sibling boards). Use `<html lang="en">`.
- **Stylesheets**: reference `./support.js` and the platform token stylesheet in `<head>` (`sigo-desk.css` for Desktop/Web, `sigo-ios.css` for iOS/iPad, `sigo-android.css` for Android). Bind root `class="{{themeClass}}"` (`sd-dark`/`sd-light`, `si-*`, or `sa-*`).
- **Tokens only**: use `var(--<token>)` from [tokens.md](../../../docs/design-system/tokens.md). Add missing tokens via `design-system` first. Avoid literal colors exceeding `docs/design/literal-colors.baseline.json` (brand marks exempt per Design Decision 0042), and never redefine token custom properties inside board `<style>` blocks (`docs/design/token-redefinitions.baseline.json`). Tighten baselines with `pnpm design:baseline` / `pnpm tokens:baseline` when clearing legacy entries.
- **State matrix**: inside `<script type="text/x-dc" data-dc-script data-props='...'>`, declare every switchable state besides `theme` (`dark`/`light`) as an `enum` or `boolean` prop, and set `$preview` to board dimensions. Only `enum`/`boolean` props generate manifest/PNG state axes.
- **Shared components**: reuse `<dc-import name="<Component>" ...>` (`DeskShell`, `PaneCard`, `ChatThread`, `RequestCard`, `DeskSettingsNav`) with kebab-case attributes where slots are not required. If changing a shared component board's props, update the code component and its `.spec.md` via `design-system` (or record a manifest deviation).
- **Semantic markup**: use semantic elements (`section`, `button`, `h1`, etc.), `role`/`aria-label`, `sc-if`/`sc-for`, and inline SVG icons so `spec.md` captures clean structure.
- **Terminology**: use canonical English product terms from [GLOSSARY.md](../../../GLOSSARY.md) and [ADR-0029](../../../docs/adr/0029-english-only-product-and-terminology.md) (`Computer`, `Remote machine`, `Needs you`, `Waiting for reply`, `Observing`, never `read-only` or `Run` in UI copy).

Done when `pnpm tokens:check` and `pnpm design:check` report zero errors on the board.

## 3. Update Manifest & Export

1. Add or update entries in `docs/design/manifest.json` for each state group × platform:
   - `state`: `data-props` values (`a|b` for multiple values).
   - `target`: route or `path#Export`.
   - `fixture`: single string with prefix `gallery:<GalleryId>` (`apps/web/src/gallery/catalog.ts`), `mobile-gallery:<Component>`, `e2e:<repo-relative-spec>#<exact test title>`, or `manual:<skill>` (must match `.agents/skills/<skill>/SKILL.md`). Required for `implemented`/`partial`; forbidden for `not-started`.
   - `status`: `implemented` | `partial` | `not-started`.
   - `deviations`: list any intentional differences from code with an issue/ticket reference.
2. Run `pnpm design:generate` to regenerate `export/<Board>.spec.md` and update `docs/design/README.md`.
3. Run `pnpm design:check` and confirm zero errors (template rendering, `<dc-import>`, token refs, and fixtures all pass).

## 4. Render Locally & Inspect PNGs

```sh
pnpm design:render <Board>                                  # all states × themes in spec.md
pnpm design:render <Board> --state <axis>=<value> --theme light
pnpm design:render:twice <Board>                            # render twice, fail on any pixel difference
```

PNGs are written to `docs/design/export/<Board>/` (gitignored, 2× scale at `canvas.json` dimensions). Inspect every rendered PNG for layout, copy, state differences, dark/light themes, overflow, and unresolved `{{...}}` placeholders. See [docs/design/export/README.md](../../../docs/design/export/README.md) for renderer details.

Rendering uses only the bundled fonts in `tooling/design/fonts` and never touches the network. If a render fails with "Text was drawn with host fonts", the board uses a family or glyph the bundle lacks: map the family in `tooling/design/src/render-fonts.ts` or add an OFL font file with its license. After touching animation, effects, or randomness in a board, run `pnpm design:render:twice <Board>`; any difference means the PNG is not a stable reference.

## 5. Syncing Token Stylesheets & Calibration (Optional External Canvas)

If maintainers also mirror boards to an external design canvas:

- Syncing regenerated token stylesheets (`sigo-desk.css`, `sigo-ios.css`, `sigo-android.css`) updates `docs/design/canvas-stylesheets.json` (`uploaded` hash + `blob` path) so local `design:render` maps blob URLs back to repo stylesheets.
- When changing `tooling/design/src/render.ts` or introducing new template constructs, calibrate local renders against reference exports using `.agents/skills/design-review/side-by-side.mjs` and record verified boards in `docs/design/export/README.md`.
- Contributors without access to any private canvas skip external publishing and note it as unverified—all repository exports and checks work 100% locally.

## Token Budget

Design work fills context fast. Follow these by default:

- Never call `list_files` on the canvas artifact: it lists about 130 entries, including type assets. Use `canvas-sync.json` and the last publish result instead.
- Do not read a whole `.dc.html` or the whole SKILL.md. Use `grep -n` for the line, then `sed -n 'a,bp'` for that range.
- Read `docs/design/export/<Board>.spec.md` for structure and copy; open `.dc.html` only for the exact values you change.
- Render one state at a time (`--state axis=value --theme light`). View a PNG only when you need to check visually.
- For cross-board searches ("which boards use X", "where is token Y"), delegate to an Explore agent and take back only its conclusion.
- Keep edits small: `edit_version` for one file, the full `publish_files` patch only for a batch.
- Split work into separate sessions: board edits, tooling changes, and canvas publish. Compact or start a new session when a phase ends.

## Publish to the Canvas

The repo is the source of truth; the canvas artifact ("Sigo design boards") is a published copy for sharing. Never edit the canvas first and pull back: change the repo, verify, then publish.

1. Edit `docs/design/*.dc.html` / `canvas.json`, then `pnpm design:generate`, `pnpm design:check`, and `pnpm design:render <Board>` for visual review.
2. `pnpm design:sync --json` runs `design:check` again and prints only the changed files as JSON (`files` with `as`/`path`, plus `remove`) compared with `docs/design/canvas-sync.json`. Token stylesheets are not included; follow the stylesheet steps below.
3. Publish with `publish_files` (mode `patch`), passing `files` from the JSON, `remove` if non-empty, `base_version` = the live version from the last publish result, and `shared_live: public` with `artifact_title`. Do not call `list_files` to find the version: the last publish result or `canvas-sync.json`'s `version` is enough. If the publish conflicts, read the live version from the refusal, not from a full listing. For a one-file tweak, use `edit_version` on that `project/<name>` path instead.
4. Run `pnpm design:sync:record <artifact-version-id>` with the version the publish returned. This records the hashes, so the next `design:sync` shows only new changes.
5. Token stylesheets: after `pnpm tokens:generate`, re-upload `sigo-desk.css` / `sigo-ios.css` / `sigo-android.css`, replace the `/_blob/` addresses in the boards, and update `docs/design/canvas-stylesheets.json` so `design:check` clears the pending notice.

Do not publish a board that fails `design:check`: `design:sync` stops on errors. Artifacts are public, so confirm the publish with the user first.

## Wrap-Up

- Confirm `pnpm check` passes.
- Hand off UI implementation to `coding-standards` ("Design-First UI") and verify before delivery with `design-review`.
