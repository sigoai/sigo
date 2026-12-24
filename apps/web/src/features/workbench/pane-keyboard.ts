import { tabPanelDomId } from "./tab-strip.tsx";

// Where typing goes after a key changed the tab or the pane. Without this the keyboard would stay in
// a terminal that is not the focused one, or nowhere.

/**
 * The Chat composer or the terminal of a pane; what lies under Chat is inert. A pane that takes no
 * text, such as a file, has the keyboard itself, so that Return and Space press none of its buttons.
 */
function typingTarget(pane: HTMLElement): HTMLElement | undefined {
  const texts = [...pane.querySelectorAll<HTMLElement>("textarea")];
  if (texts.length === 0) return pane;
  const fields = [...texts, ...pane.querySelectorAll<HTMLElement>("[tabindex='0'], button")];
  return fields.find((field) => !field.closest("[inert], [hidden]") && !field.matches(":disabled"));
}

/** Gives the keyboard to the focused pane of a tab that shows. */
export function typeInTab(tabId: string): void {
  const pane = document
    .getElementById(tabPanelDomId(tabId))
    ?.querySelector<HTMLElement>('[data-slot="pane"][data-focused="true"]');
  if (pane && !pane.contains(document.activeElement))
    typingTarget(pane)?.focus({ preventScroll: true });
}

/** The same once the page shows the change, unless something else has the keyboard by then. */
export function typeWhenIdle(tabId: string): void {
  requestAnimationFrame(() => {
    const { activeElement } = document;
    if (!activeElement || activeElement === document.body) typeInTab(tabId);
  });
}
