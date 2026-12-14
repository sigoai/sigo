/**
 * Semantic layer: semantic tokens x mode. Token name = web CSS variable `--<name>`,
 * and mobile's camelCase key is mechanically projected by the generator.
 *
 * Semantic names describe purpose only, with no platform name; platform differences live only in mode values (web / ios / android x dark / light).
 * Values come from the three board families in `docs/design`; see `primitives.ts`.
 *
 * Naming rule: name = category prefix + role [+ variant], shared across web, mobile, and boards.
 * - `surface-*`: surfaces carrying content (canvas, ground, card, modal, popover, terminal, glass ...).
 * - `fg` / `fg-*`: text and icons; `fg-on-<fill>` is foreground drawn over that fill (`fg-on-accent`, `fg-on-tile-1`).
 * - `line` / `line-*`: borders, dividers, strokes, and focus rings (`line-hair`, `line-focus`, `line-well`).
 * - `fill-*`: control fills, selection and hover, translucent fills, scrims (`fill-regular`, `fill-selected`, `fill-scrim`).
 * - Role color families, where the family name is the purpose: `accent` (brand and interaction), `status-<attention|active|done|idle>` (agent states),
 *   `danger` (destructive actions and errors), `tile-<n>` (Space and Workspace initial squares). `-dim` is a tinted wash of the color; `-ring` is its outline stroke.
 * Classify new tokens before naming them; the naming gate in `tokens.test.ts` blocks non-conforming and retired names.
 */
import { CONTROL_TOKENS } from "./semantic-controls.ts";
import type { ColorToken, ColorTokenName } from "./semantic-helpers.ts";
import { PALETTE_TOKENS } from "./semantic-palettes.ts";
import { PRESENCE_TOKENS } from "./semantic-presence.ts";
import { SURFACE_TOKENS } from "./semantic-surfaces.ts";

export type { ColorToken, ColorTokenName } from "./semantic-helpers.ts";

export const COLOR_TOKENS: Readonly<Record<ColorTokenName, ColorToken>> = {
  ...SURFACE_TOKENS,
  ...PALETTE_TOKENS,
  ...PRESENCE_TOKENS,
  ...CONTROL_TOKENS,
};
