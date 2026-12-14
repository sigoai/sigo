/**
 * Inset grouped list inside a `surface-card` panel (DeskBotChat home panel `groupBox`):
 * a `surface-group` card at rest elevation, so groups read as their own layer above the panel.
 */
export const INSET_GROUP_CLASS = "overflow-hidden rounded-card bg-surface-group shadow-rest";

/**
 * Divider above every row of an inset group except the first. It is inset 12px so it never touches
 * the group edges, while the row itself stays full-bleed for hover and selected fills.
 */
export const INSET_GROUP_DIVIDER_CLASS =
  "relative before:absolute before:inset-x-3 before:top-0 before:border-t before:border-line-hair";
