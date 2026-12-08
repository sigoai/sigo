// Device pixel ratio watcher: canvas pixel size depends on DPR and must update when moving across displays or zooming.

/**
 * Watches devicePixelRatio: when the window moves to a display with a different DPR or the browser zooms,
 * the `(resolution: Ndppx)` media query stops matching, fires the callback once, and re-subscribes for the new DPR. Returns a stop function.
 */
export function watchDevicePixelRatio(onChange: (dpr: number) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  let query: MediaQueryList | undefined;
  const listen = () => {
    query?.removeEventListener("change", changed);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    query.addEventListener("change", changed);
  };
  function changed() {
    listen();
    onChange(window.devicePixelRatio || 1);
  }
  listen();
  return () => query?.removeEventListener("change", changed);
}
