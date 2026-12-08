import { useEffect, useRef, useState } from "react";

interface UseResizableHeightOptions {
  /** Default height (number in px or percentage string such as 400 or "60%"). */
  defaultHeight: number | string;
  /** Minimum height. */
  minHeight?: number;
  /** Maximum height. */
  maxHeight?: number;
  /** Persisted height (`741px` / `60%`); `null` / omitted falls back to `defaultHeight`. Persistence is owned by the caller. */
  value?: string | null;
  /** Called on drag release with the committed height so the caller can persist it. */
  onValueCommit?: (value: string) => void;
  /** Whether to store as a percentage so it adapts when the window resizes. */
  usePercentage?: boolean;
}

interface UseResizableHeightReturn {
  /** Current container height. */
  height: string;
  /** Whether dragging is active. */
  isDragging: boolean;
  /** Container ref. */
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** onMouseDown handler for the drag handle. */
  handleMouseDown: (e: React.MouseEvent) => void;
}

function normalizeHeight(value: string | number, minHeight: number, maxHeight: number): string {
  if (typeof value === "number") {
    const clamped = Math.max(minHeight, Math.min(maxHeight, value));
    return `${clamped}px`;
  }

  const trimmedValue = value.trim();
  if (trimmedValue.startsWith("calc(") || trimmedValue.startsWith("clamp(")) {
    return trimmedValue;
  }

  if (trimmedValue.endsWith("%")) {
    return value;
  }

  const parsed = Number.parseFloat(trimmedValue);
  if (!Number.isNaN(parsed)) {
    const clamped = Math.max(minHeight, Math.min(maxHeight, parsed));
    return `${clamped}px`;
  }

  return `${minHeight}px`;
}

/**
 * Drag-to-resize height hook.
 *
 * Height persistence is owned by the caller: `value` is the persisted value and `onValueCommit` writes back on release;
 * during dragging only local pending state updates, reverting to the controlled value after release.
 */
export const useResizableHeight = (
  options: UseResizableHeightOptions,
): UseResizableHeightReturn => {
  const {
    defaultHeight,
    minHeight = 250,
    maxHeight = 800,
    value,
    onValueCommit,
    usePercentage = false,
  } = options;

  const [isDragging, setIsDragging] = useState(false);
  const [dragStartY, setDragStartY] = useState(0);
  const [dragStartHeight, setDragStartHeight] = useState(0);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  // Uncommitted height while dragging; cleared after handing off to `onValueCommit` on release to return to controlled `value`.
  const [pendingValue, setPendingValue] = useState<string | null>(null);
  const heightValue = pendingValue ?? normalizeHeight(value ?? defaultHeight, minHeight, maxHeight);
  const containerRef = useRef<HTMLDivElement>(null);

  const height = (() => {
    if (dragHeight !== null) {
      return `${dragHeight}px`;
    }

    const trimmedValue = heightValue.trim();
    if (trimmedValue.startsWith("clamp(")) {
      return trimmedValue;
    }

    if (trimmedValue.startsWith("calc(")) {
      return `clamp(${minHeight}px, ${trimmedValue}, ${maxHeight}px)`;
    }

    if (trimmedValue.endsWith("%")) {
      return `clamp(${minHeight}px, ${trimmedValue}, ${maxHeight}px)`;
    }

    return trimmedValue;
  })();

  // Handle dragging cursor state.
  useEffect(() => {
    document.body.style.cursor = isDragging ? "row-resize" : "default";
  }, [isDragging]);

  // Handle mousemove and mouseup events.
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging || !containerRef.current) return;

      // Dragging downward (increasing e.clientY) increases height.
      const deltaY = e.clientY - dragStartY;
      const newHeight = Math.max(minHeight, Math.min(maxHeight, dragStartHeight + deltaY));
      setDragHeight(newHeight);

      if (usePercentage) {
        const parentHeight = containerRef.current.parentElement?.clientHeight || 0;
        if (parentHeight) {
          const percentage = (newHeight / parentHeight) * 100;
          setPendingValue(`${percentage.toFixed(2)}%`);
        } else {
          setPendingValue(`${newHeight}px`);
        }
      } else {
        setPendingValue(`${newHeight}px`);
      }
    };

    const handleMouseUp = () => {
      setIsDragging(false);
      setDragHeight(null);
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
    dragStartY,
    dragStartHeight,
    minHeight,
    maxHeight,
    usePercentage,
    onValueCommit,
    pendingValue,
  ]);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startHeight = containerRef.current?.clientHeight || 0;
    setIsDragging(true);
    setDragStartY(e.clientY);
    setDragStartHeight(startHeight);
    // Lock to the current rendered height first to prevent jumping from defaultHeight (especially noticeable in flex-1 default state).
    setDragHeight(startHeight);
  };

  return {
    height,
    isDragging,
    containerRef,
    handleMouseDown,
  };
};
