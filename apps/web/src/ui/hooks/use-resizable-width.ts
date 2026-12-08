import { useEffect, useRef, useState } from "react";

interface UseResizableWidthOptions {
  /** Default width (number in px or percentage string such as 300 or "30%"). */
  defaultWidth: number | string;
  /** Minimum width in pixels. */
  minWidth?: number;
  /** Maximum width in pixels. */
  maxWidth?: number;
  /** Persisted width (`300px` / `30%`); `null` / omitted falls back to `defaultWidth`. Persistence is owned by the caller. */
  value?: string | null;
  /** Called on drag release with the committed width so the caller can persist it. */
  onValueCommit?: (value: string) => void;
  /** Whether to reverse drag direction (true when handle is on the right, false when on the left). Defaults to false. */
  reverse?: boolean;
}

interface UseResizableWidthReturn {
  /** Current container width with unit (e.g. "30%" or "300px"). */
  width: string;
  /** Whether dragging is active. */
  isDragging: boolean;
  /** Container ref. */
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** onMouseDown handler for the drag handle. */
  handleMouseDown: (e: React.MouseEvent) => void;
}

/**
 * Drag-to-resize width hook.
 *
 * Width persistence is owned by the caller: `value` is the persisted value and `onValueCommit` writes back on release;
 * during dragging only local pending state updates, reverting to the controlled value after release.
 */
export const useResizableWidth = (options: UseResizableWidthOptions): UseResizableWidthReturn => {
  const {
    defaultWidth,
    minWidth = 250,
    maxWidth = 600,
    value,
    onValueCommit,
    reverse = false,
  } = options;

  const [isDragging, setIsDragging] = useState(false);
  const [dragStartX, setDragStartX] = useState(0);
  const [dragStartWidth, setDragStartWidth] = useState(0);
  // Uncommitted width while dragging; cleared after handing off to `onValueCommit` on release to return to controlled `value`.
  const [pendingValue, setPendingValue] = useState<string | null>(null);
  const widthValue = pendingValue ?? value ?? defaultWidth;
  const containerRef = useRef<HTMLDivElement>(null);

  // Currently displayed width (pixels while dragging, stored value otherwise).
  const [dragWidth, setDragWidth] = useState<number | null>(null);

  const width = (() => {
    if (dragWidth !== null) {
      return `${dragWidth}px`;
    }

    // When not dragging, use clamp to enforce min/max bounds.
    const valueStr = String(widthValue);
    if (valueStr.endsWith("%")) {
      return `clamp(${minWidth}px, ${valueStr}, ${maxWidth}px)`;
    }
    return valueStr;
  })();

  // Handle dragging cursor state.
  useEffect(() => {
    document.body.style.cursor = isDragging ? "col-resize" : "default";
  }, [isDragging]);

  // Handle mousemove and mouseup events.
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging || !containerRef.current) return;

      const parentWidth = containerRef.current.parentElement?.clientWidth || 0;
      if (!parentWidth) return;

      // When reverse is false, the handle is on the left and dragging left increases width; reverse=true flips this.
      const deltaX = reverse ? e.clientX - dragStartX : dragStartX - e.clientX;
      const newPixelWidth = Math.max(minWidth, Math.min(maxWidth, dragStartWidth + deltaX));

      // Display temporary pixel width while dragging.
      setDragWidth(newPixelWidth);

      // Compute the storage format for the new width.
      let valueToStore: string;
      if (newPixelWidth <= minWidth) {
        valueToStore = `${minWidth}px`;
      } else if (newPixelWidth >= maxWidth) {
        valueToStore = `${maxWidth}px`;
      } else {
        const percentage = (newPixelWidth / parentWidth) * 100;
        valueToStore = `${percentage.toFixed(2)}%`;
      }

      setPendingValue(valueToStore);
    };

    const handleMouseUp = () => {
      setIsDragging(false);
      setDragWidth(null);
      if (pendingValue !== null) {
        onValueCommit?.(pendingValue);
      }
      setPendingValue(null);
      // Restore iframe pointer events.
      document.querySelectorAll("iframe").forEach((iframe) => {
        iframe.style.pointerEvents = "auto";
      });
    };

    if (isDragging) {
      // Disable iframe pointer events so they do not interfere with dragging.
      document.querySelectorAll("iframe").forEach((iframe) => {
        iframe.style.pointerEvents = "none";
      });
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    }

    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      // Restore iframe pointer events on cleanup.
      document.querySelectorAll("iframe").forEach((iframe) => {
        iframe.style.pointerEvents = "auto";
      });
    };
  }, [
    isDragging,
    dragStartX,
    dragStartWidth,
    minWidth,
    maxWidth,
    reverse,
    onValueCommit,
    pendingValue,
  ]);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
    setDragStartX(e.clientX);
    setDragStartWidth(containerRef.current?.clientWidth || 0);
  };

  return {
    width,
    isDragging,
    containerRef,
    handleMouseDown,
  };
};
