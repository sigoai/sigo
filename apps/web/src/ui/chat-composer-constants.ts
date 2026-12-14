// `@` at the start or after a space, then the typed part up to the caret.
export const MENTION = /(?:^|\s)@([^\s@]*)$/;
export const SEARCH_DELAY_MS = 120;
/** Elements in the composer box that keep their own press: everything else focuses the text. */
export const COMPOSER_CONTROLS =
  "button, a, input, textarea, select, label, [role='listbox'], [role='menu'], [role='option']";
