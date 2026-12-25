// Terminal observer grid measurement: fits the terminal cells to the laid-out frame and the input rows.
import type { TerminalGrid } from "@sigo/terminals/contract";
import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

import { fitsGrid, type GridMetrics, type Viewer } from "./terminal-observer-surface.ts";

export function useObserverGrid(ctx: {
  readonly bounds: MutableRefObject<{ width: number; height: number } | undefined>;
  readonly metrics: MutableRefObject<GridMetrics | undefined>;
  readonly viewer: MutableRefObject<Viewer | undefined>;
  readonly fontScale: number;
  readonly setPreferredGrid: Dispatch<SetStateAction<TerminalGrid | undefined>>;
  readonly setRestLayout: Dispatch<SetStateAction<TerminalGrid | undefined>>;
}) {
  const { bounds, metrics, viewer, fontScale, setPreferredGrid, setRestLayout } = ctx;
  /** Extra height of the message box above one line (expanded, menus); the normal screen's PTY ignores it. */
  const inputGrowth = useRef(0);
  const lastGrid = useRef<TerminalGrid>(undefined);
  /** A grid was measured once. */
  const [ready, setReady] = useState(false);

  function frameGrid(extraHeight = 0): TerminalGrid | undefined {
    const frame = bounds.current;
    const cells = metrics.current;
    const cols = frame && cells ? Math.floor(frame.width / (cells.cellWidth * fontScale)) : 0;
    const rows =
      frame && cells
        ? Math.floor((frame.height + extraHeight) / (cells.cellHeight * fontScale))
        : 0;
    return cols > 0 && rows > 0 ? { cols, rows } : undefined;
  }

  function measureGridForConnection(connection: Viewer | undefined) {
    const grid = frameGrid();
    if (grid) lastGrid.current = grid;
    if (connection) {
      if (grid) connection.preferredGrid = grid;
      else delete connection.preferredGrid;
    }
    return grid;
  }

  function measureGrid() {
    const grid = measureGridForConnection(viewer.current);
    if (grid) setReady(true);
    setPreferredGrid((current) => (grid && fitsGrid(current, grid) ? current : grid));
    const rest = frameGrid(inputGrowth.current);
    setRestLayout((current) => (rest && fitsGrid(current, rest) ? current : rest));
  }

  function initializeConnection(connection: Viewer) {
    measureGridForConnection(connection);
    return lastGrid.current;
  }

  function changeInputGrowth(points: number) {
    if (inputGrowth.current === points) return;
    inputGrowth.current = points;
    measureGrid();
  }

  return { ready, measureGrid, initializeConnection, changeInputGrowth };
}
