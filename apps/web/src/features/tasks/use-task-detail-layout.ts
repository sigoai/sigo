import type { TaskRow } from "@sigo/tasks/contract";
import { useEffect, useState } from "react";

const NARROW_CONTAINER_THRESHOLD = 860;

export function formatTaskRef(task: TaskRow, workspaceKey: string): string {
  if (task.identifier) return task.identifier;
  if (task.number !== null) return `${workspaceKey}-${String(task.number)}`;
  return task.title;
}

/** `PAY-41`, or `PAY-\u2026` until the Service has given the number. */
export function formatTaskNumber(task: TaskRow, workspaceKey: string): string {
  if (task.number === null) return `${workspaceKey}-\u2026`;
  if (!workspaceKey && task.identifier) return task.identifier;
  return `${workspaceKey}-${String(task.number)}`;
}

/** Track whether the Task detail container is narrower than the wide two-column layout. */
export function useIsNarrowDetail(
  containerRef: React.RefObject<HTMLDivElement | null>,
  forceNarrow: boolean | undefined,
): boolean {
  const [measuredNarrow, setMeasuredNarrow] = useState(false);

  useEffect(() => {
    if (forceNarrow !== undefined) return;
    const node = containerRef.current;
    if (!node) return;

    const update = () => {
      const width = node.clientWidth;
      if (width > 0) {
        setMeasuredNarrow(width < NARROW_CONTAINER_THRESHOLD);
      }
    };

    update();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(update);
      observer.observe(node);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [containerRef, forceNarrow]);

  return forceNarrow ?? measuredNarrow;
}
