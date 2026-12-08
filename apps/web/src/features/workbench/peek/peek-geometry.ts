export interface PaneGridBounds {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export type PeekPlacement =
  | { readonly kind: "fill" }
  | {
      readonly kind: "anchored";
      readonly preferredWidth: number;
      readonly minVisibleGridWidth: number;
      readonly minHeight: number;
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
    return { left: bounds.left, top: bounds.top, width: gridWidth, height: gridHeight };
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
