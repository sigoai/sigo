/** Whether the browser has what a terminal needs besides something to draw with. */
export const runsTerminals = (): boolean =>
  ![typeof WebAssembly, typeof Worker, typeof OffscreenCanvas, typeof ResizeObserver].includes(
    "undefined",
  );
