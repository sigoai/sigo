// `@` at the start or after a space, then the typed part up to the caret.
export const MENTION = /(?:^|\s)@([^\s@]*)$/;
export const SEARCH_DELAY_MS = 120;
/** Elements in the composer box that keep their own press: everything else focuses the text. */
export const COMPOSER_CONTROLS =
  "button, a, input, textarea, select, label, [role='listbox'], [role='menu'], [role='option']";

/** Chat closed while a message waited for its images. */
export const LEFT_NOTICE = {
  title: "Your message was not sent",
  detail: "Chat closed before its images were uploaded. The message is back in the field.",
};

/** What the line under the box says while images upload; `waiting`: a message goes out once they are there. */
export function uploadStatus(count: number, waiting: boolean): string {
  if (count === 0) return "";
  const uploading = `Uploading ${count} ${count === 1 ? "image" : "images"}`;
  return waiting ? `${uploading}. It is sent when that is done.` : uploading;
}
