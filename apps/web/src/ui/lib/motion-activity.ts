/**
 * Marks the root with `data-motion-paused` while the window is unfocused or the page is hidden, so
 * decorative CSS animations (the In progress `status-ping` ripple, ADR-0049 section 7) pause instead
 * of keeping the compositor awake in the background. Returns a stop function that clears the mark.
 */
export function startMotionActivity(root: HTMLElement = document.documentElement): () => void {
  function sync() {
    if (document.hidden || !document.hasFocus()) root.dataset.motionPaused = "";
    else delete root.dataset.motionPaused;
  }
  sync();
  window.addEventListener("focus", sync);
  window.addEventListener("blur", sync);
  document.addEventListener("visibilitychange", sync);
  return () => {
    window.removeEventListener("focus", sync);
    window.removeEventListener("blur", sync);
    document.removeEventListener("visibilitychange", sync);
    delete root.dataset.motionPaused;
  };
}
