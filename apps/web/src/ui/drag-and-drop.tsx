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
import { PureComponent, type ReactNode, type RefObject } from "react";

import "./styles/drag-and-drop.css";

const LAYOUT_ANIMATION = "drag-layout";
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

interface DragLayoutItem {
  readonly bounds: DOMRect;
  readonly taskId: string | undefined;
}

function dragLayoutItem(element: HTMLElement): DragLayoutItem {
  return { bounds: element.getBoundingClientRect(), taskId: element.dataset.taskId };
}

function dragLayoutElements(root: HTMLElement | null, itemAttribute: string) {
  const elements = new Map<string, HTMLElement>();
  for (const element of root?.querySelectorAll<HTMLElement>(`[${itemAttribute}]`) ?? []) {
    const id = element.getAttribute(itemAttribute);
    if (id) elements.set(id, element);
  }
  return elements;
}

/** Match an occurrence that left one label group to the same Task in the restored group. */
function movedOccurrence(
  id: string,
  item: DragLayoutItem,
  before: ReadonlyMap<string, DragLayoutItem>,
  after: ReadonlyMap<string, DragLayoutItem>,
): DragLayoutItem | undefined {
  const exact = before.get(id);
  if (exact) return exact;
  if (!item.taskId) return undefined;
  const removed = [...before].filter(
    ([oldId, old]) => !after.has(oldId) && old.taskId === item.taskId,
  );
  const added = [...after].filter(
    ([newId, next]) => !before.has(newId) && next.taskId === item.taskId,
  );
  return removed.length === 1 && added.length === 1 ? removed[0]?.[1] : undefined;
}

interface DragLayoutTransitionProps {
  readonly root: RefObject<HTMLElement | null>;
  readonly itemAttribute: string;
  readonly dragging: boolean;
  /** Changes identity when items may have moved; other renders of the owner measure nothing. */
  readonly layout: unknown;
}

type DragLayoutSnapshot = ReadonlyMap<string, DragLayoutItem> | null;

/**
 * Animates items that a new `layout` moves, including those restored by an optimistic rollback. It is a class because only
 * `getSnapshotBeforeUpdate` can measure right before React changes the DOM: positions kept from an earlier render also
 * differ after the user scrolls, and scrolling is not a move.
 */
export class DragLayoutTransition extends PureComponent<DragLayoutTransitionProps> {
  override getSnapshotBeforeUpdate(previous: DragLayoutTransitionProps): DragLayoutSnapshot {
    const { root, itemAttribute, dragging, layout } = this.props;
    // While dragging, the drop animation of the overlay already shows where the item goes.
    if (layout === previous.layout || dragging || previous.dragging) return null;
    // jsdom has no Web Animations.
    if (typeof Element.prototype.animate !== "function") return null;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    return new Map(
      [...dragLayoutElements(root.current, itemAttribute)].map(([id, element]) => [
        id,
        dragLayoutItem(element),
      ]),
    );
  }

  override componentDidUpdate(
    _previous: DragLayoutTransitionProps,
    _state: unknown,
    before: DragLayoutSnapshot,
  ) {
    if (!before) return;
    const { root, itemAttribute } = this.props;
    const elements = dragLayoutElements(root.current, itemAttribute);
    // A move that starts during another one continues from where the item is on screen.
    for (const element of elements.values())
      for (const animation of element.getAnimations())
        if (animation.id === LAYOUT_ANIMATION) animation.cancel();
    const after = new Map([...elements].map(([id, element]) => [id, dragLayoutItem(element)]));
    for (const [id, item] of after) {
      const old = movedOccurrence(id, item, before, after);
      if (!old) continue;
      const x = old.bounds.left - item.bounds.left;
      const y = old.bounds.top - item.bounds.top;
      if (x === 0 && y === 0) continue;
      elements
        .get(id)
        ?.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], {
          ...dragAnimation,
          id: LAYOUT_ANIMATION,
        });
    }
  }

  override render() {
    return null;
  }
}
