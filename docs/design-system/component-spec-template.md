# Component Spec Template

Each component has a short spec beside it named `<component-file>.spec.md` (for example, `pane-card.spec.md` next to `apps/web/src/ui/pane-card.tsx`). When a shared board component does not have a code component yet, put its spec in `docs/design-system/components/` using the board name (`BotDecisionCard.spec.md`), and move it next to the component with `component:` populated once implemented. Write the spec when adding a component, and update it in the same commit when changing structure, states, tokens, or props.

`pnpm design:check` (check `component-specs`, source [`tooling/design/src/component-specs.ts`](../../tooling/design/src/component-specs.ts)) verifies that:

- All seven level-2 headings below are present with exact names.
- `component` points to an existing file and named export; any spec next to a component must declare `component`.
- Every name listed under `## Tokens` exists in `packages/design-tokens` (`theme.css` or board stylesheets). Write CSS variable names without `--`, and semantic color names without the `color-` prefix (for example, `surface-card`).
- When `board` is set: `## States` lists the exact axes and values from the board's `data-props` (excluding `theme`), and the first column of `## Props mapping` covers all board `data-props` attributes except `theme` and `$*` with no extras.
- Every shared-component board (`Component · ...`) has a spec referencing its `board`.

Record any differences between the board and implementation (naming, props, or visuals) in `## Deviations` and in [`docs/design/manifest.json`](../design/manifest.json) under `deviations` with a ticket ID; the manifest is authoritative and the spec references the ticket.

Copy the template below and replace the angle-bracket placeholders.

```md
---
board: <BoardName without .dc.html; omit this line if the component has no board>
component: <repo-relative-path>#<ExportName>
---

# <ComponentName>

<One sentence: what it is and where it is used. Board [<BoardName>](<relative-path>.dc.html), design decision [NNNN](relative-path).>

## Structure

<Outer-to-inner blocks: root, header, body, footer… One line per block; cite token names or board numbers for sizes and padding.>

## Variants

<Fixed forms by platform or purpose (e.g., `platform=desk / ios`). Write "None." if there are none.>

## States

- `<board data-props axis>`: <value 1> / <value 2>
- `<boolean axis>`: true / false

<One or two sentences describing visible state differences. Mention code-only states not present on the board in prose here rather than as list items above.>

## Props mapping

| Board          | Code          | Notes                                                     |
| -------------- | ------------- | --------------------------------------------------------- |
| `<board prop>` | `<code prop>` | Same name, or explain how code represents this attribute. |

## Tokens

- `<token-name>`: <where it is used>

## Accessibility

<role, aria-label, aria-pressed / aria-current, keyboard focus order, screen-reader copy.>

## Do not

- <Prohibited patterns, e.g. "Do not use literal colors", "Blue is reserved for In progress", "Do not dim unfocused content".>

## Deviations

<Differences from the board with ticket IDs matching manifest deviations. Write "None." if there are none.>
```
