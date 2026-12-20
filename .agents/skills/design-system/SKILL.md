---
name: design-system
description: Use when changing Sigo design tokens (`packages/design-tokens`) or web/mobile/desktop UI component libraries (`apps/*/src/ui`): modifying or adding tokens, creating or updating component structure/states/props/token usage, writing component `.spec.md` files, registering Gallery entries, or updating Gallery screenshot baselines and axe known violations. Use `design-board` for `.dc.html` boards and `design-review` before shipping UI changes.
---

# Design System: Tokens & UI Components

Design tokens (`packages/design-tokens`) and component libraries (`apps/{web,mobile,desktop}/src/ui`) are the L1 and L2 single sources of truth. All derived artifacts (`theme.css`, `apps/desktop/theme.json`, mobile generated themes, board stylesheets, `tokens.md`, DTCG JSON, Gallery baselines) are generated from them. See [docs/design-system/README.md](../../../docs/design-system/README.md) and the header comments in `packages/design-tokens/src/semantic.ts`.

## Modifying Tokens

1. Check [tokens.md](../../../docs/design-system/tokens.md) for existing semantic tokens before adding new ones (`surface-*`, `fg`/`fg-*`, `line`/`line-*`, `fill-*`, `accent`, `status-*`, `danger`, `tile-n`).
2. Edit `packages/design-tokens/src/`: fill all 6 platform/theme slots in `semantic.ts` (`web`/`ios`/`android` × `dark`/`light`, or `absent(reason)` when inapplicable) and declare pairing surfaces on `fg*` tokens for contrast checks. Edit radii/spacing/typography/shadows in `rules.ts` and motion in `motion.ts`.
3. Run `pnpm tokens:generate` to regenerate `theme.css`, `apps/desktop/theme.json`, mobile `*.generated.*`, board stylesheets (`docs/design/sigo-*.css`), `tokens.md`, and `tokens.dtcg.json`. Never edit generated outputs by hand.
4. Run `pnpm tokens:check && pnpm vitest run --project design-tokens`. Wire every new token into a shell, component, or board (or document it under `RETAINED_TOKENS` in `src/catalog.ts`). For deprecations, add to `DEPRECATED_WEB_TOKENS` and run `pnpm tokens:baseline`. If updating board-pinned assertions in `tokens.test.ts`, cite the source board or design decision in the commit message.
5. Run Gallery regression (below), visually inspect every diff PNG to confirm only expected components changed, and update baselines. For tokens used only by shells or boards, verify visually via `design-review`.

Done when `pnpm tokens:check` passes, Gallery changes match the token's consumers, and baselines are updated.

## Creating or Updating Components

1. Inspect `apps/web/src/ui/index.ts`, `apps/mobile/src/ui/index.ts`, or `apps/desktop/src/ui/index.ts` and existing `<component>.spec.md` files; extend an existing component when possible. When implementing a shared component board, keep component names and props aligned (record exceptions in `docs/design/manifest.json`).
2. Implement:
   - **Web**: place under `apps/web/src/ui/<component>.tsx` (or directory with `index.ts`; composite patterns in `patterns/`). Use only token-derived Tailwind utilities (`bg-surface-card`, `rounded-control`, `text-body`, `p-panel-p`), named exports from `ui/index.ts`, and accessible primitives (`Button`, explicit `label`/`aria-*`, `Alert`).
   - **Mobile**: place under `apps/mobile/src/ui/<foundation|primitives|patterns|infra>/<component>/`, consume tokens via NativeWind classes or `useThemeColors()`, and re-export from `apps/mobile/src/ui/index.ts`.
   - **Desktop (NSH)**: place under `apps/desktop/src/ui/` and re-export from `apps/desktop/src/ui/index.ts`. Consume semantic tokens from `apps/desktop/theme.json` via NSH Tailwind classes (`bg-surface-*`, `text-fg*`, `border-line*`, `tint-*`, `corner-squircle`, `hover:`, `focus:`, `selected:`, `dark:`) without passing raw color values. Use `<Icon>` / `<AgentMark>` for vector glyphs and `popupMenu` / `setApplicationMenuThrottled` / `showAlertDialog` for native menus and alerts. Follow NSH reactive discipline (`apps/desktop/src/ui/README.md`): never destructure props, never create signals inside virtualized `<List>` rows, prefer `<Each>`, declare `overFocused: true` on global/overlay shortcuts, and keep `cursor-default` on buttons/tabs/menus (`cursor-pointer` only on external links).
3. Write or update `<component>.spec.md` alongside the component using [component-spec-template.md](../../../docs/design-system/component-spec-template.md) in the same commit, keeping the seven required H2 headings (`Structure`, `Variants`, `States`, `Props mapping`, `Tokens`, `Accessibility`, `Do not`). When backed by a board, set `board:` in frontmatter and match `## States` and `## Props mapping` to the board's `data-props` (`pnpm design:check` validates this).
4. Register in Gallery:
   - **Web**: add all states with deterministic fixtures under `apps/web/src/gallery/entries/*.tsx`, include the export in `covers`, and add any new page to `catalog.ts` and `registry.tsx` (`gallery.test.ts` catches unregistered exports).
   - **Mobile**: register under `apps/mobile/src/dev/gallery/entries/` (`gallery-coverage.test.ts` catches gaps).
5. Run `pnpm lint && pnpm types:check && pnpm design:check`, Web Gallery regression, and `pnpm vitest run --project mobile`. Add Playwright tests per `e2e` for interactive behavior and build natively per `verify-mobile` if native dependencies change.

## Gallery & Screenshot Baselines

Gallery renders fixed fixtures with no core or network dependencies.

- Run regression & axe:

  ```sh
  pnpm exec playwright test --config tooling/tests/playwright-gallery.config.ts tooling/tests/gallery.spec.ts
  ```

  Inspect failure diffs under `test-results/` (`*-diff.png`, `*-actual.png`, `*-expected.png`).

- Update baselines **only when every change is intentional**:
  - **macOS (`darwin`)**: `pnpm exec playwright test --config tooling/tests/playwright-gallery.config.ts tooling/tests/gallery.spec.ts --update-snapshots` → commits `tooling/tests/gallery.spec.ts-snapshots/*-web-darwin.png`.
  - **Linux (CI container)**: `pnpm gallery:linux --update-snapshots` (uses `mcr.microsoft.com/playwright:v<version>-noble` on `linux/amd64` and writes `*-web-linux.png`; pass `--grep "PaneCard|InitialTile"` when only a subset of entries changed to avoid running all 167 snapshots under emulation).
  - Both platforms' snapshot filename sets must match 1:1. When upgrading `@playwright/test`, update the pinned Playwright images in `.github/workflows/ci.yml` to the exact same version and regenerate Linux (and Darwin if rasterization changed) baselines.
- Darwin baseline provenance: `*-web-darwin.png` are local-convenience baselines, not a CI gate. They follow the maintainer's primary Mac; last regenerated on macOS 26.7.3 (SIGO-348). Record the macOS version in the commit message whenever they are regenerated. If another Mac fails only on text antialiasing (1-hundreds of pixels, no component change), do not loosen `maxDiffPixels`; regenerate on the primary Mac and commit the baselines on their own. CI compares only the Linux baselines.
- Known axe violations live in `tooling/tests/gallery-known-violations.ts` scoped by page, rule, theme, and max node count. Remove or tighten entries as they are fixed; only add entries for pre-existing token/component issues explicitly deferred with a reason.
- Preview locally: `pnpm --filter @sigo/web exec vite --config vite.gallery.config.ts` and open `/gallery.html?entry=<id>&theme=light|dark`.
- Mobile Gallery is verified on an iOS simulator build via `xcrun simctl openurl <UDID> sigo://dev/gallery` (see `verify-mobile`).

## Constraints

- Shell code must not contain visual literals (`sigo/shell-visual-literal` in `tooling/oxlint-plugin-sigo.mjs`): no raw hex/rgb colors or hardcoded font sizes/line-heights outside `ui/` (and no raw `px` utilities/style values in Web shell code).
- Fix token/component discrepancies at the source instead of overriding locally in shell code.
- Keep Web, Mobile, and Desktop UI components in their respective `apps/*/src/ui` trees and keep `packages/` React-free.
- Keep Sigo's terminal canvas implementation intact.

## Wrap-Up

- Update `exceptions` (and `status` for records without conformance results) in `docs/design/manifest.json` if shared components or board-referenced tokens changed, then run `pnpm design:generate`.
- Run `design-review` before delivering user-visible UI changes.
- Confirm `pnpm check` passes.
