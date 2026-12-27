/**
 * Web layout tokens, in px at the default font size; web output converts them to rem. Emit Tailwind spacing bridges
 * (`p-panel-p`, `px-page-x`, `h-page-header-h`, `min-h-row` ...). Not consumed by mobile.
 */
export const WEB_LAYOUT = {
  "shell-gap": 8,
  "pane-gap": 6,
  "pane-gap-dense": 4,
  "page-x": 24,
  "page-header-h": 48,
  "explainer-bar-h": 52,
  "explainer-grid-inset": 28,
  "explainer-grid-row-gap": 28,
  "explainer-preview-h": 212,
  "explainer-ready-w": 304,
  "explainer-ready-preview-h": 164,
  "section-gap": 24,
  "panel-p": 16,
  "row-dense": 28,
  row: 36,
  "row-comfy": 44,
  "qr-code": 212,
  "pane-name-height": 24,
  "pane-name-padding": 5,
  "pane-name-min": 160,
  "pane-name-max": 420,
} as const;

export const WEB_LAYOUT_USAGE: Readonly<Record<keyof typeof WEB_LAYOUT, string>> = {
  "shell-gap": "Gap between the shell inset panel and the window / sidebar.",
  "pane-gap": "Gap between workbench pane cards and around them (decision 0022).",
  "pane-gap-dense":
    "Pane card gap when a tab has more than 4 panes, to keep terminal columns (decision 0022).",
  "page-x": "Page content inline padding.",
  "page-header-h": "Page header height.",
  "explainer-bar-h": "Explainer list and reader top bar height (decision 0146).",
  "explainer-grid-inset":
    "Inline inset of the Explainer list card on wide screens (DeskExplainerList).",
  "explainer-grid-row-gap": "Block gap between Explainer grid rows (DeskExplainerList).",
  "explainer-preview-h": "Height of an Explainer preview or title card (DeskExplainerList).",
  "explainer-ready-w": "Width of the terminal ready card (DeskExplainerReader).",
  "explainer-ready-preview-h": "Height of the terminal ready card preview (DeskExplainerReader).",
  "section-gap": "Gap between page sections.",
  "panel-p": "Panel and grouped-card padding.",
  "row-dense": "Minimum height of table and order-book rows.",
  row: "Minimum height of list and menu rows.",
  "row-comfy": "Minimum height of settings rows with a description.",
  "qr-code": "Side of the add-phone QR code tile and its status placeholders (DeskAddPhone).",
  "pane-name-height": "Height of the pane name well (decision 0144).",
  "pane-name-padding": "Inline padding of the pane name well (decision 0144).",
  "pane-name-min": "Minimum pane name well width when space allows (decision 0144).",
  "pane-name-max": "Maximum pane name well width (decision 0144).",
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
