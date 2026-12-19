// Window, pane ROI, and split-divider coordinate geometry for Sigo NSH Desktop layouts (SIGO-1058).
// Coordinates are in Cocoa points relative to the window's top-left corner (for k2p --roi) or
// global display coordinates (for CGEvent clicks, divider drags, and inertial scroll injection).

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WorkbenchGeometryOptions {
  readonly windowWidth: number;
  readonly windowHeight: number;
  readonly sidebarCollapsed: boolean;
  readonly hasLayoutTree: boolean;
}

const TITLEBAR_HEIGHT_PT = 28;
const SIDEBAR_WIDTH_PT = 228;
const SHELL_PADDING_PT = 8;
const TABBAR_HEIGHT_PT = 48;
const SHELL_GAP_PT = 8;
const BOTTOM_CHROME_HEIGHT_PT = 178;
const PANE_HEADER_HEIGHT_PT = 30;
const DIVIDER_THICKNESS_PT = 6;
const ROI_INSET_PT = 4;

/** Compute the SplitTree content rect inside the window (in window-local points). */
export function splitTreeRect(options: WorkbenchGeometryOptions): Rect {
  const sidebarW = options.hasLayoutTree && !options.sidebarCollapsed ? SIDEBAR_WIDTH_PT : 0;
  const topChrome = options.hasLayoutTree
    ? TITLEBAR_HEIGHT_PT + SHELL_PADDING_PT + TABBAR_HEIGHT_PT + SHELL_GAP_PT
    : TITLEBAR_HEIGHT_PT + SHELL_PADDING_PT + 34 + SHELL_GAP_PT;

  const x = sidebarW + SHELL_PADDING_PT;
  const y = topChrome;
  const width = options.windowWidth - x - SHELL_PADDING_PT;
  const height = options.windowHeight - y - BOTTOM_CHROME_HEIGHT_PT;
  if (width < 120 || height < 120) {
    throw new Error(
      `Window ${options.windowWidth}x${options.windowHeight} leaves insufficient split-tree area (${width}x${height}).`,
    );
  }
  return { x, y, width, height };
}

/** Compute the measurement ROI for a pane inside a cols x rows uniform split grid. */
export function gridPaneRoi(
  options: WorkbenchGeometryOptions,
  cols: number,
  rows: number,
  colIndex: number,
  rowIndex: number,
): Rect {
  if (
    cols < 1 ||
    rows < 1 ||
    colIndex < 0 ||
    colIndex >= cols ||
    rowIndex < 0 ||
    rowIndex >= rows
  ) {
    throw new Error(`Invalid grid cell (${colIndex}, ${rowIndex}) for ${cols}x${rows} grid.`);
  }
  const tree = splitTreeRect(options);
  const cellW = (tree.width - (cols - 1) * DIVIDER_THICKNESS_PT) / cols;
  const cellH = (tree.height - (rows - 1) * DIVIDER_THICKNESS_PT) / rows;
  const cellX = tree.x + colIndex * (cellW + DIVIDER_THICKNESS_PT);
  const cellY = tree.y + rowIndex * (cellH + DIVIDER_THICKNESS_PT);

  const x = Math.ceil(cellX + ROI_INSET_PT);
  const y = Math.ceil(cellY + PANE_HEADER_HEIGHT_PT + ROI_INSET_PT);
  const width = Math.floor(cellW - ROI_INSET_PT * 2);
  const height = Math.floor(cellH - PANE_HEADER_HEIGHT_PT - ROI_INSET_PT * 2);
  if (width < 40 || height < 40) {
    throw new Error(
      `Pane (${colIndex},${rowIndex}) in ${cols}x${rows} grid produced too-small ROI ${width}x${height}.`,
    );
  }
  return { x, y, width, height };
}

/** Format a Rect as `--roi x,y,w,h` for `tooling/bench/key-to-pixel/cli.ts`. */
export function formatRoiArg(rect: Rect): string {
  return `${rect.x},${rect.y},${rect.width},${rect.height}`;
}

/** Return the screen-coordinate center of a window-local rect given the window's top-left origin. */
export function screenCenterOf(windowOrigin: Point, localRect: Rect): Point {
  return {
    x: Math.round(windowOrigin.x + localRect.x + localRect.width / 2),
    y: Math.round(windowOrigin.y + localRect.y + localRect.height / 2),
  };
}

/** Compute screen-coordinate start and drag target for the vertical sigo.divider in a 2-pane row split. */
export function twoPaneDividerDragPoints(
  windowOrigin: Point,
  options: WorkbenchGeometryOptions,
  dragDeltaX = -220,
): { readonly start: Point; readonly target: Point } {
  const tree = splitTreeRect(options);
  const dividerCenterLocalX =
    tree.x + (tree.width - DIVIDER_THICKNESS_PT) / 2 + DIVIDER_THICKNESS_PT / 2;
  const dividerCenterLocalY = tree.y + tree.height / 2;
  const start: Point = {
    x: Math.round(windowOrigin.x + dividerCenterLocalX),
    y: Math.round(windowOrigin.y + dividerCenterLocalY),
  };
  const minX = Math.round(windowOrigin.x + tree.x + 120);
  const maxX = Math.round(windowOrigin.x + tree.x + tree.width - 120);
  const targetX = Math.max(minX, Math.min(maxX, start.x + dragDeltaX));
  return {
    start,
    target: { x: targetX, y: start.y },
  };
}
