export interface PaneGridBounds {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export type PeekPlacement =
  | { readonly kind: "fill"; readonly outset?: number }
  | {
      readonly kind: "anchored";
      readonly preferredWidth: number;
      readonly minVisibleGridWidth: number;
      readonly minHeight: number;
      readonly outset: number;
    }
  | {
      readonly kind: "bottom";
      readonly preferredHeight?: number;
      readonly heightRatio?: number;
      readonly minHeight: number;
      readonly maxHeightRatio?: number;
      readonly outset: number;
    };

export interface PeekGeometry {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function computePeekGeometry(
  bounds: PaneGridBounds,
  placement: PeekPlacement,
): PeekGeometry {
  const gridWidth = Math.max(0, bounds.right - bounds.left);
  const gridHeight = Math.max(0, bounds.bottom - bounds.top);
  if (placement.kind === "fill") {
    const outset = placement.outset ?? 0;
    return {
      left: gridWidth === 0 ? bounds.left : bounds.left - outset,
      top: Math.max(0, bounds.top - outset),
      width: gridWidth === 0 ? 0 : gridWidth + outset * 2,
      height: gridHeight === 0 ? 0 : gridHeight + outset * 2,
    };
  }
  if (placement.kind === "bottom") {
    const {
      preferredHeight,
      heightRatio = 0.4,
      minHeight,
      maxHeightRatio = 0.85,
      outset,
    } = placement;
    const rawHeight = preferredHeight ?? Math.round(gridHeight * heightRatio);
    const maxHeight = Math.floor(gridHeight * maxHeightRatio);
    const minClamped = Math.min(minHeight, gridHeight);
    const innerHeight =
      gridHeight === 0
        ? 0
        : Math.min(gridHeight, Math.max(minClamped, Math.min(maxHeight, rawHeight)));
    return {
      left: gridWidth === 0 ? bounds.left : bounds.left - outset,
      top: Math.max(0, bounds.bottom - innerHeight),
      width: gridWidth === 0 ? 0 : gridWidth + outset * 2,
      height: innerHeight === 0 ? 0 : innerHeight + outset,
    };
  }

  const { preferredWidth, minVisibleGridWidth, minHeight, outset } = placement;
  const desired = Math.min(preferredWidth, gridWidth);
  const coverGrid = gridWidth - desired < minVisibleGridWidth;
  return {
    left: gridWidth === 0 ? bounds.left : coverGrid ? bounds.left - outset : bounds.right - desired,
    top: Math.max(0, bounds.top - outset),
    width: gridWidth === 0 ? 0 : coverGrid ? gridWidth + outset * 2 : desired + outset,
    height: Math.max(minHeight, bounds.bottom - bounds.top + outset * 2),
  };
}
