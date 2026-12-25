// Terminal observer grid measurement: fits the terminal cells to the laid-out frame and the input rows.
import type { TerminalGrid } from "@sigo/terminals/contract";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";

import { fitsGrid, type GridMetrics, type Viewer } from "./terminal-observer-surface.ts";

export function useObserverGrid(ctx: {
  readonly bounds: MutableRefObject<{ width: number; height: number } | undefined>;
  readonly metrics: MutableRefObject<GridMetrics | undefined>;
  readonly viewer: MutableRefObject<Viewer | undefined>;
  readonly fontScale: number;
  readonly setPreferredGrid: Dispatch<SetStateAction<TerminalGrid | undefined>>;
}) {
  const { bounds, metrics, viewer, fontScale, setPreferredGrid } = ctx;

  function frameGrid(): TerminalGrid | undefined {
    const frame = bounds.current;
    const cells = metrics.current;
    const cols = frame && cells ? Math.floor(frame.width / (cells.cellWidth * fontScale)) : 0;
    const rows = frame && cells ? Math.floor(frame.height / (cells.cellHeight * fontScale)) : 0;
    return cols > 0 && rows > 0 ? { cols, rows } : undefined;
  }

  function measureGridForConnection(connection: Viewer | undefined) {
    const grid = frameGrid();
    if (connection) {
      if (grid) connection.preferredGrid = grid;
      else delete connection.preferredGrid;
    }
    return grid;
  }

  function measureGrid() {
    const grid = measureGridForConnection(viewer.current);
    setPreferredGrid((current) => (grid && fitsGrid(current, grid) ? current : grid));
  }

  return { frameGrid, measureGrid, measureGridForConnection };
}
