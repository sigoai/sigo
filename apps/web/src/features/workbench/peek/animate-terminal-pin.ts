import { animate, transitions } from "../../../ui/motion/index.ts";
import { afterPaint } from "../after-paint.ts";

/** Give the pane handoff a visible destination without keeping the Peek's observer mounted. */
export function animateTerminalPin(from: DOMRectReadOnly, paneId: string): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  afterPaint(() => {
    const pane = document.querySelector(
      `.workbench-layer:not([data-layer-hidden]) .workbench-tree:not([hidden]) [data-layout-pane="${CSS.escape(paneId)}"]`,
    );
    const to = pane?.getBoundingClientRect();
    if (!to?.width || !to.height) return;
    const outline = document.createElement("div");
    outline.className = "terminal-peek-pin-transition";
    Object.assign(outline.style, {
      left: `${from.left}px`,
      top: `${from.top}px`,
      width: `${from.width}px`,
      height: `${from.height}px`,
    });
    document.body.append(outline);
    void animate(
      outline,
      {
        x: to.left - from.left,
        y: to.top - from.top,
        width: to.width,
        height: to.height,
        opacity: [0.85, 0],
      },
      transitions.slow,
    ).then(() => outline.remove());
  });
}
