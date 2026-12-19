import { Accessibility, PointerActivationConstraints } from "@dnd-kit/dom";
import {
  DragDropProvider,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  type DragMoveEvent,
} from "@dnd-kit/react";
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

import "./styles/drag-and-drop.css";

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
            : { duration: 150, easing: "ease" }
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
export function useDragLayoutTransition(
  root: RefObject<HTMLElement | null>,
  dragging: boolean,
  itemAttribute: string,
) {
  const previous = useRef<{ bounds: Map<string, DOMRect>; dragging: boolean } | null>(null);
  useLayoutEffect(() => {
    const bounds = new Map<string, DOMRect>();
    const elements = root.current?.querySelectorAll<HTMLElement>(`[${itemAttribute}]`);
    const last = previous.current;
    const reduced =
      typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const element of elements ?? []) {
      const id = element.getAttribute(itemAttribute);
      if (!id) continue;
      const next = element.getBoundingClientRect();
      bounds.set(id, next);
      const old = last?.bounds.get(id);
      if (reduced || dragging || last?.dragging || !old) continue;
      const x = old.left - next.left;
      const y = old.top - next.top;
      if ((x !== 0 || y !== 0) && typeof element.animate === "function") {
        element.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], {
          duration: 150,
          easing: "ease",
        });
      }
    }
    previous.current = { bounds, dragging };
  });
}
