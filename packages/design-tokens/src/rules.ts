/**
 * Rules layer: derivation helpers and non-color scales. Both shells read values from here rather than hardcoding them.
 */
import { absent, type Absent, type ModeValues } from "./modes.ts";

/**
 * Three radius categories (aligned with iOS 27):
 * - fixed: containers and text input shells use named tiers;
 * - capsule: fixed-height controls always use h/2, see `capsuleRadius`;
 * - concentric: nested blocks match their outer shell, inner = outer - inset, see `concentricRadius`.
 */
export const RADIUS = {
  xs: 4,
  sm: 6,
  md: 8,
  lg: 10,
  xl: 12,
  card: 14,
  banner: 18,
  sheet: 20,
  grouped: 22,
  full: 999,
} as const;

export const RADIUS_USAGE: Readonly<Record<keyof typeof RADIUS, string>> = {
  xs: "Fixed: small marks, inner tiles of tight nests.",
  sm: "Fixed: small inline containers.",
  md: "Fixed: compact containers and compact input shells.",
  lg: "Fixed: containers.",
  xl: "Fixed: text input shells (Field, amount / price boxes).",
  card: "Fixed: cards, tall input shells.",
  banner: "Fixed: inline status banners above the terminal (connection lost).",
  sheet: "Fixed: bottom-sheet top corners.",
  grouped:
    "Fixed: iOS inset grouped radius (IOS_METRICS grouped-radius) for state cards and glass banners.",
  full: "Capsule when the height is unknown (dots, avatars). Known heights use capsuleRadius(h).",
} as const satisfies Readonly<Record<keyof typeof RADIUS, string>>;

/** capsule category: radius = height / 2 (observed across iOS buttons, segmented controls, and switches). */
export function capsuleRadius(height: number): number {
  return height / 2;
}

/** concentric category: inner radius = outer radius - inset, floored at 0. */
export function concentricRadius(outer: number, inset: number): number {
  return Math.max(0, outer - inset);
}

/**
 * Web radius tiers (ADR-0056). Concentric rule: outer -> inner always subtracts `CONCENTRIC_INSET`,
 * sibling surfaces at the same layer share the same tier; fixed-height controls are always capsule.
 *
 * Emits `--radius-<name>` and Tailwind `rounded-<name>`. The theme clears Tailwind's default scale
 * (`--radius-*: initial`), so `rounded-lg` / `rounded` / `rounded-full` are unavailable and only names defined here are valid.
 */
export const CONCENTRIC_INSET = 6;

export const WEB_RADIUS = {
  panel: 16,
  card: 12,
  // row = panel - inset, inner = card - inset; isolatedDeclarations disallows calling functions here, asserted in tokens.test.ts.
  row: 10,
  inner: 6,
  bubble: 24,
} as const;

export const WEB_RADIUS_USAGE: Readonly<
  Record<keyof typeof WEB_RADIUS | "tile" | "capsule", string>
> = {
  panel:
    "Floating surfaces in the window: sidebar, home panel, terminal pane cards, dialogs, sheets, command palette.",
  card: "Cards and groups inside a surface: content cards, inset grouped lists, menus, selects, popovers, toasts.",
  row: "Rows inside a panel (panel − 6): sidebar and list rows, selected fills.",
  inner:
    "Blocks nested inside a card (card − 6): menu rows, code and preview blocks, thumbnails, kbd, inline code.",
  bubble:
    "Message bubbles and the message composer: capsule at one line (CSS clamps to h/2), fixed corners once text wraps.",
  tile: "Square marks: Space tiles, icon tiles, checkboxes. 22.5% of the side, Apple app-icon proportion.",
  capsule:
    "Fixed-height controls and round marks: buttons, segmented controls, inputs, selects, badges, chips, avatars, dots.",
} as const;

/** Proportional radius for square marks: side x 22.5%. Percentage radius on a square produces circular corners. */
export const TILE_RADIUS = "22.5%";

/** Capsule: larger than half the height of any control, so browsers clamp to h/2. */
export const CAPSULE_RADIUS = "9999px";

export interface WebRadiusDeclaration {
  readonly name: string;
  readonly value: string;
  readonly usage: string;
}

const px = (value: number) => `${value}px`;

/** Radius declarations emitted for the web shell and board stylesheets, ordered outer to inner. */
export function webRadiusDeclarations(): WebRadiusDeclaration[] {
  return [
    ...(["panel", "card", "row", "inner", "bubble"] as const).map((name) => ({
      name,
      value: px(WEB_RADIUS[name]),
      usage: WEB_RADIUS_USAGE[name],
    })),
    { name: "tile", value: TILE_RADIUS, usage: WEB_RADIUS_USAGE.tile },
    { name: "capsule", value: CAPSULE_RADIUS, usage: WEB_RADIUS_USAGE.capsule },
  ];
}

/**
 * Web layout tokens (px). Emit `--<name>` on `:root` and Tailwind spacing bridges
 * (`p-panel-p`, `px-page-x`, `h-page-header-h`, `min-h-row` ...). Not consumed by mobile.
 */
export const WEB_LAYOUT = {
  "shell-gap": 8,
  "pane-gap": 6,
  "pane-gap-dense": 4,
  "page-x": 24,
  "page-header-h": 48,
  "section-gap": 24,
  "panel-p": 16,
  "row-dense": 28,
  row: 36,
  "row-comfy": 44,
  "qr-code": 212,
} as const;

export const WEB_LAYOUT_USAGE: Readonly<Record<keyof typeof WEB_LAYOUT, string>> = {
  "shell-gap": "Gap between the shell inset panel and the window / sidebar.",
  "pane-gap": "Gap between workbench pane cards and around them (decision 0022).",
  "pane-gap-dense":
    "Pane card gap when a tab has more than 4 panes, to keep terminal columns (decision 0022).",
  "page-x": "Page content inline padding.",
  "page-header-h": "Page header height.",
  "section-gap": "Gap between page sections.",
  "panel-p": "Panel and grouped-card padding.",
  "row-dense": "Minimum height of table and order-book rows.",
  row: "Minimum height of list and menu rows.",
  "row-comfy": "Minimum height of settings rows with a description.",
  "qr-code": "Side of the add-phone QR code tile and its status placeholders (DeskAddPhone).",
} as const satisfies Readonly<Record<keyof typeof WEB_LAYOUT, string>>;

/**
 * Web density scopes: DeskAppearance Comfortable / Compact. Comfortable = `WEB_LAYOUT` defaults;
 * Compact overrides these layout tokens (sidebar and tab row heights) inside `[data-density="compact"]`.
 * The board only provides copy, so compact values step down one rung on the 4px grid.
 */
export const WEB_DENSITY = {
  compact: { row: 32, "row-dense": 24 },
} as const;

/**
 * Mobile layout tokens (pt). Emit Tailwind spacing extensions for `apps/mobile` (`px-gutter` ...). Not consumed by web.
 */
export const MOBILE_LAYOUT = {
  gutter: 16,
  "banner-pad": 14,
  "line-gap": 3,
  "dot-offset": 5,
} as const;

export const MOBILE_LAYOUT_USAGE: Readonly<Record<keyof typeof MOBILE_LAYOUT, string>> = {
  gutter: "Screen-edge inline padding of lists and sections (Inset primitive, px-gutter).",
  "banner-pad":
    "Padding of state cards and banners (py on IOSStateOffline / LostControl, px on Reconnect).",
  "line-gap": "Gap between a card's title line and its secondary line.",
  "dot-offset": "Top offset that centres a 10pt status dot on the first body line of a state card.",
} as const satisfies Readonly<Record<keyof typeof MOBILE_LAYOUT, string>>;

/** Control height scale (px). */
export const CONTROL_HEIGHTS = {
  web: { sm: 26, default: 34, lg: 40, xl: 48 },
  mobile: { small: 28, regular: 34.33, large: 50.33 },
} as const;

export const CONTROL_HEIGHTS_USAGE: {
  readonly web: {
    readonly sm: "sm button, icon-sm, sm field shell (h-6.5).";
    readonly default: "Default button (h-8.5).";
    readonly lg: "lg button (h-10).";
    readonly xl: "xl button (h-12).";
  };
  readonly mobile: {
    readonly small: "Button size small: inline text actions, compact row actions. iOS controlSize .small.";
    readonly regular: "Button size regular: in-card and secondary sheet actions. iOS controlSize .regular.";
    readonly large: "Button size large: primary CTAs. iOS controlSize .large.";
  };
} = {
  web: {
    sm: "sm button, icon-sm, sm field shell (h-6.5).",
    default: "Default button (h-8.5).",
    lg: "lg button (h-10).",
    xl: "xl button (h-12).",
  },
  mobile: {
    small: "Button size small: inline text actions, compact row actions. iOS controlSize .small.",
    regular: "Button size regular: in-card and secondary sheet actions. iOS controlSize .regular.",
    large: "Button size large: primary CTAs. iOS controlSize .large.",
  },
} as const satisfies {
  readonly [P in keyof typeof CONTROL_HEIGHTS]: Readonly<
    Record<keyof (typeof CONTROL_HEIGHTS)[P], string>
  >;
};

/**
 * Measured mobile iOS 27 metrics (px / pt). Subsequent mobile UI library components read from here instead of hardcoding numbers.
 */
export const IOS_METRICS = {
  "hit-target": 44,
  "bar-height": 54,
  "bar-height-large": 106,
  "bar-button": 44,
  "bar-edge": 16,
  "toggle-width": 63,
  "toggle-height": 28,
  "toggle-thumb-width": 37,
  "toggle-thumb-inset": 2,
  "toggle-layout-width": 61,
  "segmented-track": 32,
  "segmented-thumb": 28,
  "segmented-layout": 31,
  "slider-layout": 31,
  "slider-track": 6,
  "slider-thumb-width": 37,
  "slider-thumb-height": 24,
  "search-field": 44,
  // Same value as RADIUS.grouped (isolatedDeclarations forbids referencing constants); tokens.test.ts asserts equality.
  "grouped-radius": 22,
  "sheet-radius": 38,
  "sheet-radius-bottom": 54,
  "sheet-inset": 8,
  "sheet-large-top": 62,
  "grabber-width": 60,
  "grabber-height": 4,
  "menu-width": 250,
  "menu-row": 42,
  "menu-padding": 10,
  "menu-radius": 34,
  "tab-bar-height": 62,
  "tab-bar-inset": 21,
} as const;

export const IOS_METRICS_USAGE: Readonly<Record<keyof typeof IOS_METRICS, string>> = {
  "hit-target": "Minimum tappable area (HIG): visuals under 44 pad with hitSlop.",
  "bar-height": "Navigation bar height, inline title.",
  "bar-height-large": "Navigation bar height with a large title.",
  "bar-button": "Bar button glass circle, visual diameter.",
  "bar-edge": "Distance from the screen edge to a bar button's visual edge.",
  "toggle-width": "Switch track, visual width.",
  "toggle-height": "Switch track height.",
  "toggle-thumb-width": "Switch thumb width.",
  "toggle-thumb-inset": "Switch thumb inset from the track edge.",
  "toggle-layout-width": "Switch SwiftUI layout-box width.",
  "segmented-track": "Segmented control track, visual height.",
  "segmented-thumb": "Segmented control selected block, visual height.",
  "segmented-layout": "Segmented control SwiftUI layout-box height.",
  "slider-layout": "Slider SwiftUI intrinsic height.",
  "slider-track": "Slider track thickness.",
  "slider-thumb-width": "Slider thumb width.",
  "slider-thumb-height": "Slider thumb height.",
  "search-field": "Search field height, capsule.",
  "grouped-radius": "Inset grouped list section radius.",
  "sheet-radius": "Sheet top corner radius.",
  "sheet-radius-bottom": "Medium sheet bottom corner radius.",
  "sheet-inset": "Medium sheet side and bottom inset.",
  "sheet-large-top": "Large sheet top offset from the screen top.",
  "grabber-width": "Sheet grabber width.",
  "grabber-height": "Sheet grabber height.",
  "menu-width": "Pull-down menu panel width.",
  "menu-row": "Menu row height.",
  "menu-padding": "Menu panel vertical padding.",
  "menu-radius": "Menu panel radius.",
  "tab-bar-height": "Floating tab bar plate height.",
  "tab-bar-inset": "Floating tab bar side inset.",
} as const satisfies Readonly<Record<keyof typeof IOS_METRICS, string>>;

/**
 * Measured mobile Android (Material 3) metrics (dp), symmetric with `IOS_METRICS`.
 */
export const ANDROID_METRICS = {
  "navigation-bar-height": 80,
  "navigation-bar-bottom": 12,
  "top-app-bar-height": 64,
  "list-item-height": 72,
} as const;

export const ANDROID_METRICS_USAGE: Readonly<Record<keyof typeof ANDROID_METRICS, string>> = {
  "navigation-bar-height": "M3 NavigationBar height, without the system navigation inset.",
  "navigation-bar-bottom":
    "M3 NavigationBar label-area bottom padding; replaced by a larger system inset when present.",
  "top-app-bar-height": "M3 small top app bar height.",
  "list-item-height":
    "M3 three-line list item minimum height (leading avatar, title, supporting text).",
} as const satisfies Readonly<Record<keyof typeof ANDROID_METRICS, string>>;

/** Spacing: Tailwind default 4px grid, shared across both shells. */
export const SPACING_UNIT_PX = 4;

export const SPACING_USAGE = {
  "0.5": "Segmented toggle track padding (p-0.5).",
  "1": "Icon-to-label gap in small and default buttons.",
  "1.5": "sm button horizontal padding; segmented item padding.",
  "2": "Default button padding; compact field padding.",
  "3": "lg button padding; field shell horizontal padding.",
  "4": "xl button padding; card padding.",
  "8": "Container inline padding.",
} as const;

export {
  DRAG_SOURCE_WASH_OPACITY,
  MOBILE_TYPE_RAMP,
  WEB_FONT_WEIGHT,
  WEB_STROKE,
  WEB_TYPE_RAMP,
  webRem,
  type TypeStep,
} from "./rules-type.ts";

/**
 * Z-index scale: overlays are always above modals -- overlays are triggered by something already visible, whereas modals cannot be triggered by overlays.
 * Toasts are outside this scale (sonner manages its own z-index).
 */
export const Z_INDEX = { modal: 60, overlay: 70, tooltip: 80 } as const;

export const Z_INDEX_USAGE: Readonly<Record<keyof typeof Z_INDEX, string>> = {
  modal: "Dialog, alert-dialog, sheet, drawer.",
  overlay: "Popover, dropdown, select, context menu. Overlays always sit above modals.",
  tooltip: "Tooltips, above overlays. Toasts are outside this scale.",
} as const satisfies Readonly<Record<keyof typeof Z_INDEX, string>>;

/** CSS token name for an elevation level: `lift` -> `elevation-lift`. */
export function elevationTokenName(level: string): string {
  return `elevation-${level}`;
}

/** Elevation level from a CSS token name: `elevation-lift` -> `lift`. */
export function elevationLevel(tokenName: string): string {
  return tokenName.startsWith("elevation-") ? tokenName.slice("elevation-".length) : tokenName;
}

/**
 * Elevation shadows (per mode). Web emits `--elevation-*`, bridged via `@theme inline` to `shadow-*`;
 * mobile uses RN `boxShadow` strings. Dark mode conveys depth primarily via elevated surface colors, with shadows only outlining edges.
 */
export const ELEVATION: {
  readonly overlay: {
    readonly "web-dark": "0 10px 30px -6px rgba(0, 0, 0, 0.6), 0 4px 10px -2px rgba(0, 0, 0, 0.45)";
    readonly "web-light": "0 8px 24px -6px rgba(0, 0, 0, 0.14), 0 2px 6px -2px rgba(0, 0, 0, 0.1)";
    readonly "ios-dark": "0px 4px 16px rgba(0,0,0,0.4)";
    readonly "ios-light": "0px 4px 16px rgba(0,0,0,0.1)";
    readonly "android-dark": "0px 4px 16px rgba(0,0,0,0.4)";
    readonly "android-light": "0px 4px 16px rgba(0,0,0,0.1)";
  };
  readonly modal: {
    readonly "web-dark": "0 24px 70px -12px rgba(0, 0, 0, 0.55), 0 8px 22px -8px rgba(0, 0, 0, 0.4)";
    readonly "web-light": "0 24px 70px -18px rgba(0, 0, 0, 0.22)";
    readonly "ios-dark": "none";
    readonly "ios-light": "0px -2px 24px rgba(0,0,0,0.12)";
    readonly "android-dark": "none";
    readonly "android-light": "0px -2px 24px rgba(0,0,0,0.12)";
  };
  readonly "card-hover": {
    readonly "web-dark": "none";
    readonly "web-light": "0 6px 18px rgba(20, 40, 35, 0.1)";
    readonly "ios-dark": Absent;
    readonly "ios-light": Absent;
    readonly "android-dark": Absent;
    readonly "android-light": Absent;
  };
  readonly lift: {
    readonly "web-dark": "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)";
    readonly "web-light": "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)";
    readonly "ios-dark": "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)";
    readonly "ios-light": "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)";
    readonly "android-dark": "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)";
    readonly "android-light": "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)";
  };
  readonly rest: {
    readonly "web-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)";
    readonly "web-light": "0 0 0 1px rgba(0, 0, 0, 0.08)";
    readonly "ios-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)";
    readonly "ios-light": "0 0 0 1px rgba(0, 0, 0, 0.08)";
    readonly "android-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)";
    readonly "android-light": "0 0 0 1px rgba(0, 0, 0, 0.08)";
  };
  readonly sidebar: {
    readonly "web-dark": "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 0.5px rgba(255, 255, 255, 0.07), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)";
    readonly "web-light": "0 0 0 0.5px rgba(0, 0, 0, 0.07), 0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)";
    readonly "ios-dark": Absent;
    readonly "ios-light": Absent;
    readonly "android-dark": Absent;
    readonly "android-light": Absent;
  };
  readonly floating: {
    readonly "web-dark": Absent;
    readonly "web-light": Absent;
    readonly "ios-dark": "0px 8px 30px rgba(0,0,0,0.25)";
    readonly "ios-light": "0px 8px 30px rgba(0,0,0,0.25)";
    readonly "android-dark": Absent;
    readonly "android-light": Absent;
  };
} = {
  overlay: {
    "web-dark": "0 10px 30px -6px rgba(0, 0, 0, 0.6), 0 4px 10px -2px rgba(0, 0, 0, 0.45)",
    "web-light": "0 8px 24px -6px rgba(0, 0, 0, 0.14), 0 2px 6px -2px rgba(0, 0, 0, 0.1)",
    "ios-dark": "0px 4px 16px rgba(0,0,0,0.4)",
    "ios-light": "0px 4px 16px rgba(0,0,0,0.1)",
    "android-dark": "0px 4px 16px rgba(0,0,0,0.4)",
    "android-light": "0px 4px 16px rgba(0,0,0,0.1)",
  },
  modal: {
    "web-dark": "0 24px 70px -12px rgba(0, 0, 0, 0.55), 0 8px 22px -8px rgba(0, 0, 0, 0.4)",
    "web-light": "0 24px 70px -18px rgba(0, 0, 0, 0.22)",
    "ios-dark": "none",
    "ios-light": "0px -2px 24px rgba(0,0,0,0.12)",
    "android-dark": "none",
    "android-light": "0px -2px 24px rgba(0,0,0,0.12)",
  },
  "card-hover": {
    "web-dark": "none",
    "web-light": "0 6px 18px rgba(20, 40, 35, 0.1)",
    "ios-dark": absent("No pointer hover on mobile"),
    "ios-light": absent("No pointer hover on mobile"),
    "android-dark": absent("No pointer hover on mobile"),
    "android-light": absent("No pointer hover on mobile"),
  },
  lift: {
    "web-dark":
      "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)",
    "web-light":
      "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)",
    "ios-dark":
      "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)",
    "ios-light":
      "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)",
    "android-dark":
      "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)",
    "android-light":
      "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)",
  },
  rest: {
    "web-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)",
    "web-light": "0 0 0 1px rgba(0, 0, 0, 0.08)",
    "ios-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)",
    "ios-light": "0 0 0 1px rgba(0, 0, 0, 0.08)",
    "android-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)",
    "android-light": "0 0 0 1px rgba(0, 0, 0, 0.08)",
  },
  sidebar: {
    "web-dark":
      "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 0.5px rgba(255, 255, 255, 0.07), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)",
    "web-light":
      "0 0 0 0.5px rgba(0, 0, 0, 0.07), 0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)",
    "ios-dark": absent("iPad sidebar sits flush against the edge and does not float"),
    "ios-light": absent("iPad sidebar sits flush against the edge and does not float"),
    "android-dark": absent("Android has no floating sidebar"),
    "android-light": absent("Android has no floating sidebar"),
  },
  floating: {
    "web-dark": absent("Web has no floating glass controls"),
    "web-light": absent("Web has no floating glass controls"),
    "ios-dark": "0px 8px 30px rgba(0,0,0,0.25)",
    "ios-light": "0px 8px 30px rgba(0,0,0,0.25)",
    "android-dark": absent(
      "Android tab bar is docked to the bottom (M3 NavigationBar), not floating",
    ),
    "android-light": absent(
      "Android tab bar is docked to the bottom (M3 NavigationBar), not floating",
    ),
  },
} as const satisfies Readonly<Record<string, ModeValues>>;

export const ELEVATION_USAGE: Readonly<Record<keyof typeof ELEVATION, string>> = {
  overlay: "Popover, dropdown, tooltip, toast.",
  modal: "Dialog, sheet. One step above overlay.",
  "card-hover": "Card hover. Web dark relies on the card-hover surface lift instead.",
  lift: "Floating surface lifted above the workbench, such as a work notice, toast or popover (dark adds a top inner highlight).",
  rest: "Unfocused pane card and grouped settings cards: a neutral 1px ring, no drop shadow.",
  sidebar:
    "Floating panel inside the window (desktop sidebar, home panel): a line-hair 0.5px edge plus the lift shadow (decision 0055).",
  floating: "Floating glass that hovers over content: the iOS floating tab bar (IOSInbox).",
} as const satisfies Readonly<Record<keyof typeof ELEVATION, string>>;
