export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Rect {
  readonly origin: { readonly x: number; readonly y: number };
  readonly size: Size;
}

const DEFAULT_SIZE: Size = { width: 1120, height: 760 };
export const LIVE_PREVIEW_MIN_SIZE: Size = { width: 480, height: 360 };
/** Each window sits this far from the one before it, so none covers another. */
const STEP = 24;

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/** Reads a kept size. Anything that is not one gives the size of a first window. */
export function parsePreviewSize(raw: string | null): Size {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (typeof value === "object" && value !== null && "width" in value && "height" in value) {
      const { width, height } = value;
      if (typeof width === "number" && typeof height === "number") {
        const { width: minWidth, height: minHeight } = LIVE_PREVIEW_MIN_SIZE;
        if (width >= minWidth && height >= minHeight) return { width, height };
      }
    }
  } catch {
    // Not JSON: the first size is fine.
  }
  return DEFAULT_SIZE;
}

/** Puts a window over the middle of `anchor`, whole inside the work `area` of its display. */
export function placePreview(kept: Size, area: Rect, anchor: Rect, others: number) {
  const width = Math.min(kept.width, area.size.width);
  const height = Math.min(kept.height, area.size.height);
  const offset = others * STEP;
  return {
    size: { width, height },
    position: {
      x: clamp(
        anchor.origin.x + (anchor.size.width - width) / 2 + offset,
        area.origin.x,
        area.origin.x + area.size.width - width,
      ),
      y: clamp(
        anchor.origin.y + (anchor.size.height - height) / 2 + offset,
        area.origin.y,
        area.origin.y + area.size.height - height,
      ),
    },
  };
}
