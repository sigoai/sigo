/** As long as the light of `data-lit` is there (`--duration-pulse`). */
const LIT_MS = 2000;

/**
 * Brings the message `seq` of a conversation into view and lights it. One that is not drawn itself, such as the
 * instructions of a Routine, gives way to the next one.
 */
export function showMessage(root: ParentNode | null | undefined, seq: number): void {
  const messages = [...(root?.querySelectorAll<HTMLElement>("[data-message]") ?? [])];
  const found = messages.find(({ dataset }) => Number(dataset.message) >= seq) ?? messages.at(-1);
  if (!found) return;
  found.scrollIntoView({ block: "center" });
  found.focus({ preventScroll: true });
  found.dataset.lit = "";
  setTimeout(() => delete found.dataset.lit, LIT_MS);
}
