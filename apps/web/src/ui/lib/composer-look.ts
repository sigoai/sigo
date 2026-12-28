// The look the session Chat composer (ChatComposer) and the Bot chat composer (MessageComposer) share, so the two read
// the same (ChatThread and DeskBotChat boards, decision 0119).

/**
 * The floating box: `radius-panel`, `surface-float` on `elevation-composer` (a hairline and a soft, wide shadow, no
 * outline); the shadow deepens to `elevation-composer-focus` while the field has focus (decision 0148), and while something above the field is asked.
 */
export const COMPOSER_BOX_CLASS =
  "rounded-panel bg-surface-popover transition-shadow focus-within:shadow-composer-focus";

/** The 28px ghost `+` at the start of the row. */
export const COMPOSER_PLUS_CLASS =
  "my-0.5 grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-fill-hover";

/** The field's label, padding 4 around the text. */
export const COMPOSER_FIELD_CLASS = "flex min-w-0 flex-1 p-1";

/** The draft: 15/24 (`body-xl`), one line to start, growing to eight, then it scrolls. */
export const COMPOSER_TEXT_CLASS =
  "field-sizing-content max-h-48 min-h-6 flex-1 resize-none border-0 bg-transparent p-0 text-body-xl text-fg outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed";

/** The Send slot's 32px capsule, shared by Send and Stop. */
export const COMPOSER_SLOT_CLASS =
  "grid size-8 flex-none place-items-center rounded-capsule border-0 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface-popover";
