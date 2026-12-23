---
status: accepted
---

# Motion System: One Token Scale, Motion on Web, Reanimated on Mobile

Both platforms share the motion scale in `@sigo/design-tokens` (`MOTION_DURATION`, `MOTION_EASING`, `MOTION_SPRING`). Web and Desktop use [motion](https://motion.dev/) (`motion/react`), while mobile uses `react-native-reanimated`. This ADR supplies the rationale formerly referenced by a non-existent "ADR-0246" comment in token sources.

## Rationale

- Terminal and workbench interfaces should avoid visible overshoot. Easing `y` values stay within `[0, 1]` and springs overshoot by at most 1%, enforced by `packages/design-tokens/src/tokens.test.ts`.
- Small elements animate in 150–300 ms, full panels in at most ~400 ms, and looping animations use `pulse`. Exits are shorter than enters so transitions never hold the user back.
- Translation and scale amplitudes stay subtle; when Reduced Motion is enabled, only opacity transitions remain.

## Decision

### Division of responsibility

| Scenario                                                                       | Mechanism                                                                                                |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Hover, color, focus feedback, spinners, skeletons                              | CSS: Tailwind `transition-*` and `animate-*`                                                             |
| Radix overlays (`Dialog`, `Popover`, `Tooltip`, `Accordion`), `sonner`, `vaul` | Keep existing CSS animations; Radix controls exit timing and switching to `motion` requires `forceMount` |
| Conditional mount/unmount (list changes, banners, view transitions)            | `motion`: `AnimatePresence` + `m.*` + `presence` presets                                                 |
| Layout animations (sliding indicators, reordering, sibling reflow)             | `motion`: `layout` / `layoutId`, `m.Reorder`                                                             |
| Interruptible displacement and dragging                                        | `motion` spring: `transitions.spring`                                                                    |

### Web runtime (`apps/web/src/ui/motion/`)

- **Single entry point**: `index.ts`. Shells, UI components, and tests must import only from here; the `sigo/motion` lint rule forbids importing `motion`, `motion/*`, `framer-motion`, `motion-dom`, or `motion-utils` directly. Mobile is forbidden from using `motion`.
- **`MotionProvider` mounted once at the app root**:
  - `LazyMotion strict`: loads the `domMax` feature bundle lazily via dynamic `import()` in a separate chunk out of the initial bundle. `strict` errors if full `motion.*` components are used accidentally, so only `m` (from `motion/react-m`, where `m.Reorder` works with `LazyMotion`) is exported.
  - `MotionConfig reducedMotion="user"`: honors the OS Reduced Motion preference (including in Electron), skipping transform motion while retaining opacity and color changes.
  - Default `transition` uses `base` duration with `standard` easing.
- **Single feature bundle**: feature registration is global and lazily loaded out of the initial bundle, so `domMax` is used directly without splitting a second bundle for layout animations.
- **Presets (`presets.ts`)**: `transitions.{standard, enter, exit, surface, emphasized, spring}` and `presence.{fade, rise, scale, collapse}`, all derived from design tokens. `sigo/motion` forbids literal `duration`, `delay`, `ease`, `stiffness`, `damping`, `mass`, `bounce`, and `visualDuration` inside `transition` props (target values like `y: 4` are allowed). Imperative `animate()` calls from `useAnimate` are checked in code review.

### CSS reduced motion

`apps/web/src/ui/styles/reduced-motion.css` removes transitions (`0s`) and collapses animations to `0.01ms` and one iteration under `prefers-reduced-motion: reduce`, landing on the end state rather than using `animation: none` (which would prevent Radix from receiving `animationend` before unmounting overlays). `animate-spin` is exempted because progress spinners convey ongoing activity (permitted by WCAG 2.3.3).

### Testing

- **Vitest**: `ui/testing/setup.ts` sets `MotionGlobalConfig.skipAnimations` so animations settle instantly and `AnimatePresence` unmounts immediately; tests needing a provider render `<MotionProvider skipAnimations>`.
- **Playwright**: sets `reducedMotion: "reduce"` globally. Because Electron ignores Playwright's `use` option and Chromium's `--force-prefers-reduced-motion` flag proved ineffective in Electron, `desktop-fixture.ts` calls `emulateMedia` per window. `motion.spec.ts` verifies both CSS degradation and lazy feature-chunk loading across both media preferences.
- **Initial bundle size**: `apps/web` emits a Vite manifest, and `tooling/tests/web-bundle.test.mjs` asserts the motion feature bundle is referenced only via dynamic import and absent from the entry chunk.

### Versioning

Pin to major version `^14`; review Motion's CHANGELOG and [React upgrade guide](https://motion.dev/docs/react-upgrade-guide) before upgrading, and never rely on undocumented APIs.

## Non-goals

- Do not migrate Radix, `sonner`, or `vaul` animations to `motion`.
- Do not introduce `motion` on mobile.
- Do not adopt React's `ViewTransition` (`AnimateView`) until a design board requires it.

## Addendum (2026-12-08): DeskShell dual-rail spring engine exception

Expanding, collapsing, and drag-resizing the wide-screen (`>720px`) `DeskShell` rails (left sidebar `264px ↔ 0px` and right Files rail `220–480px ↔ 0px`) is an explicit exception to keeping layout transitions inside `motion/react` components:

- **Adopted**: A React-free `ShellMotionController` (`apps/web/src/features/workbench/shell-motion.ts`) steps `MOTION_SPRING.railEnter` (~240ms) and `MOTION_SPRING.railExit` (~185ms) from `@sigo/design-tokens` using fixed sub-steps for refresh-rate independence and velocity-preserving interruption. On each `requestAnimationFrame` tick, it writes shell CSS custom properties (`--shell-left`, `--shell-right`, opacity, parallax) and synchronously commits `CanvasStage` geometry in the exact same frame—pre-allocating the backing canvas once, suppressing per-pane `ResizeObserver` DOM reads, mathematically resizing cached title-bar `ChromeSnapshot`s, and deferring foreground PTY `resize()` calls until settle so TUI programs and remote Relay sessions receive a single clean `SIGWINCH`. Under `prefers-reduced-motion: reduce` or narrow viewports (`<=720px`), rails settle synchronously on the triggering frame.
- **Superseded — CSS `grid-template-columns` transition (2026-12-04)**: relied on asynchronous `ResizeObserver` notifications (0.5–1 frame lag on 120Hz displays), triggered per-frame DOM layout thrashing and title-bar re-snapshotting, could not preserve velocity across mid-flight reversals or drag-resize fling releases, and only covered the left track.
- **Rejected — compositor-only overlay (`transform` + end-of-animation snap)**: leaves the main terminal stage width stale until the animation ends, causing a visible jump on pane cards at completion.
- **Rejected — `motion` FLIP (`layout`)**: scales intermediate WebGPU/WebGL2 terminal canvases and pane cards during reflow and forces layout-correction wrappers throughout the workbench tree.

This exception applies only to the `DeskShell` left/right rail tracks. Conditional mount/unmount UI (including the Files rail filter bar) and shared-element animations continue to follow the table above.
