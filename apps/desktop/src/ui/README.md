# Desktop UI Component Library (`apps/desktop/src/ui`)

Shared NSH UI primitives for the native macOS desktop workbench (`ADR-0087`). Feature code under `apps/desktop/src/` composes primitives from `src/ui/` instead of writing raw color values, bare `nsh/base` controls, or text-character icons.

## Styling & Design Tokens

- **Single source of truth**: `apps/desktop/theme.json` is generated from `@sigo/design-tokens` (`pnpm tokens:generate`) in shadcn `cssVars` format and referenced by `apps/desktop/nsh.json` (`"theme": "theme.json"`). Never edit `theme.json` by hand; `pnpm tokens:check` fails on drift.
- **No raw color literals**: `src/ui/` components expose semantic `variant`, `size`, `tone`, state, and slot props only. Do not pass raw hex/rgb/oklch strings or manual JS color resolution into feature components.
- **Native appearance & interaction states**: Use `setColorScheme()` for theme switching and NSH Tailwind classes (`bg-surface-*`, `text-fg*`, `border-line*`, `tint-*`, `hover:`, `focus:`, `selected:`, `dark:`) so light/dark and interaction state updates stay inside Rust without JS re-renders.
- **Corner shape & cursor discipline**:
  - Default to `corner-squircle` on rounded desktop surfaces and controls.
  - Buttons, tabs, and menu items keep the macOS system arrow cursor (`cursor-default`).
  - Only external links (`<ExternalLink>`) use `cursor-pointer`.
  - Navigation chrome (title bar, sidebar, tab bar, menus) disables text selection (`select-none`).

## NSH Reactive & Performance Discipline

1. **Never destructure component props**: NSH components run once (Solid-style fine-grained reactivity). Destructuring `props` breaks reactive prop tracking; always read `props.<field>` inside reactive expressions or JSX bindings.
2. **Never create signals inside virtualized `List` rows**: NSH documents that virtualized `<List>` cells are recycled across items; creating `signal()` inside a row renderer leaks/corrupts cell state. Derive row state from the item value or store state outside the list.
3. **Prefer `<Each>` for dynamic lists**: `<Each of={...} key={...}>` reconciles by key without rebuilding unchanged items. Array `.map()` works for static tuples, but rebuilds elements on every update.
4. **Declare `overFocused: true` on global and overlay shortcuts**: Keyboard shortcuts that must fire while a text input, search field, or terminal view holds focus must declare `overFocused: true`.
5. **Do not drive state machines from `LayoutAnimation.onEnd`**: On native hosts, `LayoutAnimation`'s `onEnd` callback is a duration timer rather than a real completion signal. Keep state transitions independent of `onEnd`.
6. **Pass props on with `split`**: a JSX prop is a getter, so `props.tooltip` builds a new element at every read, and NSH evaluates a computed spread again at every read of any prop. `{...(props.tooltip !== undefined && { tooltip: props.tooltip })}` built 52 tooltips for one `IconButton`. Write `const [passed] = split(props, ["testID", "tooltip"])` and `{...passed}`: the getters stay live and nothing is built twice. `sigo/plain-spread` rejects any other spread in `src/ui/`. `split` passes on the keys that the parent had at mount, so a prop that comes later must be there from the start with the value `undefined`.

## Native Menus & Confirmations

- Use `popupMenu()` (wrapping `Menu.popup`) for context menus and pure action dropdowns; use `setApplicationMenuThrottled()` (wrapping `Menu.setApplicationMenu`) so high-frequency title updates do not rebuild `NSMenu` when structure is unchanged.
- NSH desktop ignores `destructive` styling on native menu items. Separate destructive actions with `{ type: "separator" }`, explicit verb copy, and follow-up confirmation via `showAlertDialog()` / `confirmAlert()`.
- Under `--features automation`, `popupMenu()` records the last opened menu model to `SigoMenuProbe` so Playwright tests can inspect `test.menu.snapshot` and invoke items via `test.menu.select`. `showAlertDialog()` records its title and description for `test.alert.list`.
