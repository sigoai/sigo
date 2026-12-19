import { Accessibility, PointerActivationConstraints } from "@dnd-kit/dom";
import {
  DragDropProvider,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  type DragMoveEvent,
} from "@dnd-kit/react";
import { MOTION_DURATION, MOTION_EASING } from "@sigo/design-tokens";
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

import "./styles/drag-and-drop.css";

const dragAnimation = {
  duration: MOTION_DURATION.fast.value,
  easing: "cubic-bezier(" + MOTION_EASING.standard.join(",") + ")",
};

const sensors = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === "touch"
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 4 })],
    preventActivation: (event) =>
      event.target instanceof Element &&
      !event.target.closest("[data-drag-handle]") &&
      !!event.target.closest("button,input,textarea,select,[contenteditable=true],[data-no-drag]"),
  }),
];

export interface DragLocation {
  readonly sourceId: string;
  readonly targetId: string | null;
  readonly targetElement: Element | undefined;
  readonly x: number;
  readonly y: number;
}

function location(operation: DragMoveEvent["operation"]): DragLocation | undefined {
  if (!operation.source) return undefined;
  return {
    sourceId: String(operation.source.id),
    targetId: operation.target ? String(operation.target.id) : null,
    targetElement: operation.target?.element,
    x: operation.position.current.x,
    y: operation.position.current.y,
  };
}

export function DragSurface({
  children,
  overlay,
  onStart,
  onMove,
  onEnd,
}: {
  readonly children: ReactNode;
  readonly overlay: (id: string) => ReactNode;
  readonly onStart: (id: string, bounds: DOMRect | undefined) => void;
  readonly onMove: (location: DragLocation) => void;
  readonly onEnd: (location: DragLocation | undefined) => void;
}) {
  function move(operation: DragMoveEvent["operation"]) {
    const next = location(operation);
    if (next) onMove(next);
  }
  return (
    <DragDropProvider
      sensors={sensors}
      plugins={(defaults) => defaults.filter((plugin) => plugin !== Accessibility)}
      onDragStart={({ operation }) => {
        if (operation.source)
          onStart(String(operation.source.id), operation.source.element?.getBoundingClientRect());
      }}
      onDragMove={({ operation }) => move(operation)}
      onDragOver={({ operation }) => move(operation)}
      onDragEnd={({ operation, canceled }) => onEnd(canceled ? undefined : location(operation))}
    >
      {children}
      <DragOverlay
        dropAnimation={
          typeof matchMedia !== "undefined" &&
          matchMedia("(prefers-reduced-motion: reduce)").matches
            ? null
            : dragAnimation
        }
      >
        {(source) => overlay(String(source.id))}
      </DragOverlay>
    </DragDropProvider>
  );
}

export function useDragItem(id: string, disabled: boolean) {
  const { ref, handleRef, isDragSource } = useDraggable({ id, disabled });
  return { ref, handleRef, isDragSource };
}

export function useDropTarget(id: string) {
  const { ref, isDropTarget } = useDroppable({ id });
  return { ref, isDropTarget };
}

/** Animate changed layout positions, including rows restored by optimistic rollback. */
interface DragLayoutItem {
  readonly bounds: DOMRect;
  readonly taskId: string | undefined;
}

function dragLayoutBounds(elements: NodeListOf<HTMLElement> | undefined, itemAttribute: string) {
  const items = new Map<string, DragLayoutItem>();
  for (const element of elements ?? []) {
    const id = element.getAttribute(itemAttribute);
    if (!id) continue;
    items.set(id, {
      bounds: element.getBoundingClientRect(),
      taskId:
        element.dataset.taskId ??
        element.querySelector<HTMLElement>("[data-task-id]")?.dataset.taskId,
    });
  }
  return items;
}

/** Match an occurrence that left one label group to the same Task in the restored group. */
function movedOccurrenceBounds(
  id: string,
  item: DragLayoutItem,
  before: ReadonlyMap<string, DragLayoutItem>,
  after: ReadonlyMap<string, DragLayoutItem>,
): DOMRect | undefined {
  const exact = before.get(id);
  if (exact) return exact.bounds;
  if (!item.taskId) return undefined;
  const removed = [...before].filter(
    ([oldId, old]) => !after.has(oldId) && old.taskId === item.taskId,
  );
  const added = [...after].filter(
    ([newId, next]) => !before.has(newId) && next.taskId === item.taskId,
  );
  return removed.length === 1 && added.length === 1 ? removed[0]?.[1].bounds : undefined;
}

export function useDragLayoutTransition(
  root: RefObject<HTMLElement | null>,
  dragging: boolean,
  itemAttribute: string,
) {
  const previous = useRef<{ bounds: Map<string, DragLayoutItem>; dragging: boolean } | null>(null);
  useLayoutEffect(() => {
    const elements = root.current?.querySelectorAll<HTMLElement>(`[${itemAttribute}]`);
    const bounds = dragLayoutBounds(elements, itemAttribute);
    const last = previous.current;
    const reduced =
      typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const element of elements ?? []) {
      const id = element.getAttribute(itemAttribute);
      if (!id) continue;
      const item = bounds.get(id);
      if (!item || !last) continue;
      const next = item.bounds;
      const old = movedOccurrenceBounds(id, item, last.bounds, bounds);
      if (reduced || dragging || last?.dragging || !old) continue;
      const x = old.left - next.left;
      const y = old.top - next.top;
      if ((x !== 0 || y !== 0) && typeof element.animate === "function") {
        element.animate(
          [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
          dragAnimation,
        );
      }
    }
    previous.current = { bounds, dragging };
  });
}
