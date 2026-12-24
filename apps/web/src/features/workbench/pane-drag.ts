import type { LayoutNode } from "@sigo/layout/contract";
import { createStore, type ManagedStore } from "@sigo/state";
import type { PaneDrop, SplitRules } from "@sigo/terminal-engine/bindings";
import type { PointerEvent } from "react";

import type { PanePlace } from "./core-layout.ts";
import { followDrag, type DragPoint } from "./pointer-drag.ts";

// A pane on its way to another place (decision 0082): within its tab, into another tab, or into a
// new one. The rules for places inside a tab are Desktop's, in sigo-layout-machine.

export type PaneDragTarget =
  | { readonly kind: "stage"; readonly drop: PaneDrop }
  | { readonly kind: "tab"; readonly tabId: string }
  | { readonly kind: "new-tab" };

export interface DraggedPane {
  readonly place: PanePlace;
  readonly root: LayoutNode;
  readonly title: string;
  readonly agent: string | null;
  /** Only a terminal can go to another tab. */
  readonly terminal: string | null;
}

export interface PaneDrag {
  readonly pane: DraggedPane;
  readonly at: DragPoint;
  readonly target: PaneDragTarget | undefined;
}

export interface PaneDragOptions {
  readonly rules: SplitRules;
  readonly onDrop: (place: PanePlace, target: PaneDragTarget) => void;
  /** The layout of its tab changed on the way. */
  readonly onOvertaken: () => void;
}

function stageTarget(
  stage: Element,
  { x, y }: DragPoint,
  { place, root }: DraggedPane,
  rules: SplitRules,
  previous: PaneDragTarget | undefined,
): PaneDragTarget | undefined {
  const { left, top, width, height } = stage.getBoundingClientRect();
  const drop = rules.paneDrop(
    JSON.stringify(root),
    width,
    height,
    place.paneId,
    x - left,
    y - top,
    previous?.kind === "stage" ? JSON.stringify(previous.drop.target) : undefined,
  );
  return drop && { kind: "stage", drop };
}

export class PaneDragging {
  readonly store: ManagedStore<{ readonly drag: PaneDrag | undefined }> = createStore(() => ({
    drag: undefined as PaneDrag | undefined,
  }));
  #stop: (() => void) | undefined;
  #options: PaneDragOptions;

  constructor(options: PaneDragOptions) {
    this.#options = options;
  }

  configure(options: PaneDragOptions): void {
    this.#options = options;
  }

  /** The person pressed the name of a pane. */
  press(event: PointerEvent<HTMLElement>, pane: DraggedPane, onClick: () => void): void {
    this.#stop?.();
    const clear = () => this.store.setState({ drag: undefined });
    const stop = followDrag(event, {
      onClick,
      onCancel: clear,
      onMove: (at) => {
        const previous = this.store.getState().drag?.target;
        this.store.setState({ drag: { pane, at, target: this.#targetAt(at, pane, previous) } });
      },
      onDrop: () => {
        const target = this.store.getState().drag?.target;
        clear();
        if (target) this.#options.onDrop(pane.place, target);
      },
    });
    this.#stop = () => {
      stop();
      clear();
    };
  }

  /** The tab has these panes now. When they are not the ones that were picked up, it is over. */
  follow(tabId: string, root: LayoutNode | undefined): void {
    const pane = this.store.getState().drag?.pane;
    if (!pane || pane.place.tabId !== tabId || pane.root === root) return;
    if (root && JSON.stringify(pane.root) === JSON.stringify(root)) return;
    this.stop();
    this.#options.onOvertaken();
  }

  stop(): void {
    this.#stop?.();
    this.#stop = undefined;
  }

  #targetAt(
    at: DragPoint,
    pane: DraggedPane,
    previous: PaneDragTarget | undefined,
  ): PaneDragTarget | undefined {
    const under = document.elementFromPoint(at.x, at.y);
    const stage = under?.closest('[data-slot="tab-stage"]');
    if (stage) return stageTarget(stage, at, pane, this.#options.rules, previous);
    if (!pane.terminal || !under?.closest('[data-slot="tab-strip"]')) return undefined;
    const tab = under.closest<HTMLElement>('[data-slot="layout-tab"]');
    const tabId = tab?.dataset["tabId"];
    if (!tabId) return { kind: "new-tab" };
    return tabId === pane.place.tabId ? undefined : { kind: "tab", tabId };
  }
}
