# Sigo Design Foundations and Component Libraries

This document explains the directory structure and relationships of Sigo's design tokens and component libraries. For step-by-step rules on changing tokens, adding components, writing specs, registering Gallery entries, and updating visual baselines, see the [`design-system` skill](../../.agents/skills/design-system/SKILL.md).

## Directory layout

- `packages/design-tokens`: single source of truth for design tokens (React-free).
  - `src/primitives.ts`: raw palette values from the three board families (surface ramps, status colors, accent colors, Space tile colors).
  - `src/modes.ts`: 6 modes = platform (`web` / `ios` / `android`) × color scheme (`dark` / `light`). The `web` mode also serves desktop; the mobile generator emits separate palettes for iOS and Android selected by `ThemeProvider`. Components never branch on platform—platform differences live only in mode values, and slots missing from a mode declare `absent(reason)` explicitly.
  - `src/semantic.ts`: semantic tokens × 6 modes. Naming convention (SIGO-132, shared by web, mobile, and design boards): `<category>-<purpose>`. `surface-*` are content surfaces (`surface-canvas`, `surface-ground`, `surface-card`, `surface-modal`); `fg` / `fg-*` are text and icons (`fg-muted`, `fg-subtle`, and `fg-on-<fill>` on top of a fill); `line` / `line-*` are borders, dividers, and focus rings (`line-hair`, `line-focus`); `fill-*` are control backgrounds, selections, translucent fills, and scrims (`fill-regular`, `fill-selected`, `fill-scrim`); role color families name their role directly (`accent` / `accent-dim`, `status-attention` / `status-active` / `status-done` / `status-idle` with `-dim` tint fills and `-ring` strokes, `danger`, `tile-1…4`). `tokens.test.ts` enforces naming rules and blocks legacy names. Transitional aliases (`info`, `working`, `success`, `warning`, `sidebar-*`) and `chart-*` slots were removed in SIGO-91.
  - `src/rules.ts`: border radii, layout spacing, control heights, z-index layers, and shadows. `src/rules-type.ts` holds the type scales: `WEB_TYPE_RAMP` for the interface, one token for each size by role ([text rules](../design/rules/text.md)), and `WEB_PROSE_RAMP` (`prose-*`) for Documents. Web sizes are emitted in rem and the root stays at `100%`; Desktop takes the interface steps in px.
  - `src/motion.ts`: durations, easings, and springs.
  - `src/css.ts`: generator for web `theme.css`. `:root` and scoped `.light` define the light baseline; `.dark` overrides dark mode; `.light` enables local light previews inside a dark root (e.g., Appearance theme cards).
  - `src/theme.css`: generated output, committed to git—do not edit by hand.
  - `src/board.ts`: design-board stylesheet generator (`web` mode for Desk/Web, `ios` mode for iOS, using the same CSS variable names as `theme.css`).
  - `src/catalog.ts`: full semantic token catalog (semantic colors + `elevation-*` shadows), `RETAINED_TOKENS` (unreferenced tokens intentionally kept with rationale), and `DEPRECATED_WEB_TOKENS` (deprecated web tokens, replacements, and rationale).
  - `src/checks.ts`: `tokens:check` verifications: all 6 mode slots populated (missing ones must use `absent(reason)`, and `var()` aliases must resolve in the same mode); every `fg` / `fg-*` declares its carrying surfaces and passes contrast per mode; board `var(--x)` references must resolve to a token or board-local variable, and boards using `.sd-*` / `.si-*` must have values in web/iOS modes; boards may not locally redefine token variables (existing count tracked in `docs/design/token-redefinitions.baseline.json`, monotonic decrease tightened with `pnpm tokens:baseline`); unreferenced tokens fail unless listed in `RETAINED_TOKENS`; web shell Tailwind color utilities and token-namespace `var(--x)` must exist in `theme.css`; web references to deprecated tokens must not exceed `docs/design/deprecated-token-references.baseline.json` (tightened with `pnpm tokens:baseline`).
  - `src/reference.ts` → [`tokens.md`](./tokens.md): concise token reference with one row per token (6 mode values, usage, and when not to use); `src/dtcg.ts` → [`tokens.dtcg.json`](./tokens.dtcg.json): DTCG 2025.10 interchange output validated by `src/dtcg-validate.ts`. Both are generated—do not edit by hand.
- `apps/web/src/ui`: Web component library built on React + Radix + Tailwind v4.
  - Root `*.tsx`: single-file primitives (`button`, `dialog`, `sidebar`, etc.); multi-file components use a directory with `index.ts` (currently `date-picker/`).
  - `patterns/`: composed patterns (`DataTable`, `Panel`, `EmptyState`, etc.).
  - `motion/`: dedicated entry point for the `motion` package (kept out of the main entry).
  - `hooks/`, `lib/`: shared hooks and pure utilities / style constants.
  - `styles/base.css`: hand-written non-token CSS.
  - `index.ts`: public entry point.
- `apps/mobile/src/ui`: Mobile component library (established in SIGO-15).
  - `foundation/`: token consumption surface (hit targets, radii, motion, tones).
  - `primitives/`: pure visual primitives and data display components.
  - `patterns/`: composed patterns, including chat building blocks.
  - `infra/`: infrastructure primitives (sheets, pagers, swipe actions, keyboard containers).
  - `index.ts`: sole public entry point; shells must not deep-import subdirectories.
- `apps/web/src/gallery`: Web component Gallery (dev URL `apps/web/gallery.html?entry=<id>&theme=light|dark`; excluded from production builds). `catalog.ts` registers entries, `entries/*.tsx` implement pages, and `fixtures.ts` holds static data. Screenshot regression and axe checks live in `tooling/tests/gallery.spec.ts`, baselines in `tooling/tests/gallery.spec.ts-snapshots/`, and known axe violations in `tooling/tests/gallery-known-violations.ts`.
- `apps/mobile/src/dev/gallery`: Mobile component Gallery, included only in `__DEV__` builds and opened via `sigo://dev/gallery` or the dev menu (`entries/*.tsx` grouped by page).
- `apps/mobile/src/platform/theme`: Mobile theme adapter layer; `*.generated.*` files are generated from `packages/design-tokens` via `pnpm tokens:generate`.

Because Sigo's `packages/` layer is strictly React-free, web and mobile UI components live inside their respective apps; only tokens and type contracts are shared across platforms.

## Component specifications

Each component carries a sibling `<component>.spec.md` file (see [component-spec-template.md](./component-spec-template.md) for the template and `design:check` rules). Shared design-board components without a code implementation yet keep their specs in `docs/design-system/components/` (created on demand).

| Shared board component                               | Code component                                                                                                 | Specification                                                                                                                                                 |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [PaneCard](../design/PaneCard.dc.html)               | `PaneCard` (`apps/web/src/ui/pane-card.tsx`)                                                                   | [pane-card.spec.md](../../apps/web/src/ui/pane-card.spec.md)                                                                                                  |
| [DeskShell](../design/DeskShell.dc.html)             | `DesktopShell` (`apps/desktop/src/DesktopShell.tsx`)                                                           | [DesktopShell.spec.md](../../apps/desktop/src/DesktopShell.spec.md)                                                                                           |
| [DeskSettingsNav](../design/DeskSettingsNav.dc.html) | `DeskSettingsNav` (`apps/web/src/features/settings/settings-dialog.tsx`)                                       | [settings-dialog.spec.md](../../apps/web/src/features/settings/settings-dialog.spec.md)                                                                       |
| [RequestCard](../design/RequestCard.dc.html)         | `RequestCard` (`apps/web/src/ui/request-card.tsx`, `apps/mobile/src/ui/patterns/request-card/RequestCard.tsx`) | [request-card.spec.md](../../apps/web/src/ui/request-card.spec.md), [RequestCard.spec.md](../../apps/mobile/src/ui/patterns/request-card/RequestCard.spec.md) |
| [ChatThread](../design/ChatThread.dc.html)           | `ChatThread` (`apps/web/src/ui/chat-thread.tsx`)                                                               | [chat-thread.spec.md](../../apps/web/src/ui/chat-thread.spec.md)                                                                                              |

Any naming or prop mismatches are recorded as deviations in [manifest.json](../design/manifest.json).
