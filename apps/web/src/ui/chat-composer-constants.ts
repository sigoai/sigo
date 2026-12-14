// `@` at the start or after a space, then the typed part up to the caret.
export const MENTION = /(?:^|\s)@([^\s@]*)$/;
export const SEARCH_DELAY_MS = 120;
/** Elements in the composer box that keep their own press: everything else focuses the text. */
export const COMPOSER_CONTROLS =
  "button, a, input, textarea, select, label, [role='listbox'], [role='menu'], [role='option']";

/** The Send slot's 32px capsule, shared by Send and Stop. */
export const SLOT =
  "grid size-8 flex-none place-items-center rounded-capsule border-0 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface-popover";
