/**
 * Gives the keyboard to the focused pane of the tab in front: to its terminal, or to the message
 * field where Chat lies over it. It takes no control.
 */
export function focusFrontPane(): void {
  const inputs = document.querySelectorAll<HTMLElement>(
    '[data-slot="pane"][data-focused="true"] textarea',
  );
  [...inputs].find((input) => !input.closest("[hidden], [inert]"))?.focus({ preventScroll: true });
}
