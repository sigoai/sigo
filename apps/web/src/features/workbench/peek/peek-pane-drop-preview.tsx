import type { PaneDropTarget } from "./use-peek-shell.ts";

import "./peek-shell.css";

export function PeekPaneDropPreview({
  target,
  slot,
}: {
  readonly target: PaneDropTarget | null;
  readonly slot: string;
}) {
  if (!target?.overGrid) return null;
  const { left, top, width, height, direction } = target;
  return (
    <div
      aria-hidden="true"
      data-slot={slot}
      data-direction={direction}
      className="peek-pane-drop-frame"
      style={{ left, top, width, height }}
    >
      <span className="peek-pane-drop-badge">Drop to open as pane</span>
    </div>
  );
}
