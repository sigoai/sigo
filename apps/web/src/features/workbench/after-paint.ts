// After this frame paints (SIGO-290): when switching workbench scenes in place, the click frame only updates selection and canvas;
// re-rendering the page for the new URL and the workbench for the new selection is deferred until after paint, avoiding blocking the click frame or joining React transitions (which stall behind route loading).

/** Invoke `callback` after the current frame paints (or on the next task if the page is in the background). Returns a cancel function. */
export function afterPaint(callback: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  const next = () => {
    frame = undefined;
    timer = setTimeout(callback, 0);
  };
  if (typeof requestAnimationFrame !== "function" || document.visibilityState === "hidden") next();
  else frame = requestAnimationFrame(next);
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (timer !== undefined) clearTimeout(timer);
  };
}

/** Resolve at the start of the next frame (wait frame-by-frame for DOM structure to appear). */
export function nextPaint(): Promise<void> {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}
