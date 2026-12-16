type PeekPointerDismissal = "keep-open" | "close" | "close-and-restore-focus";

export function getPeekPointerDismissal(
  target: EventTarget | null,
  sheet: HTMLElement | null,
  keepOpenSelectors: readonly string[],
): PeekPointerDismissal {
  if (!(target instanceof Element)) return "keep-open";
  if (sheet?.contains(target) || keepOpenSelectors.some((selector) => target.closest(selector))) {
    return "keep-open";
  }
  if (target.closest("[data-scratch-sheet], [data-scratch-toggle], [data-tab-create-trigger]"))
    return "keep-open";
  if (sheet?.matches(".terminal-peek") && target.closest("[data-workbench-settings]"))
    return "keep-open";
  const receivesFocus = target.closest(
    "[data-layout-pane], .terminal-viewport, button, a, input, select, textarea, [role='tab'], [role='menuitem']",
  );
  return receivesFocus ? "close" : "close-and-restore-focus";
}
