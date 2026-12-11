import type { LayoutNode } from "@sigo/layout/contract";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { tabKey } from "./canvas-stage.ts";
import { useCanvasStage } from "./use-canvas-stage.ts";

// Terminal Peek uses a one-pane stage with the workbench layout engine and its canvas.

const PEEK_SPACE = "terminal-peek";
const PEEK_PANE = "terminal-peek";

export function SingleTerminalStage({
  terminal,
  spaceId = PEEK_SPACE,
  paneId = PEEK_PANE,
  children,
}: {
  /** Switching the overlay terminal swaps the stage's tab key. */
  terminal: string;
  /** Space identifier used for canvas stage registration (defaults to Terminal Peek). */
  spaceId?: string;
  /** Pane identifier used for canvas stage registration (defaults to Terminal Peek). */
  paneId?: string;
  children: ReactNode;
}) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const stage = useCanvasStage(element);
  const tree = useRef<HTMLDivElement>(null);
  const leaf = useRef<HTMLDivElement>(null);
  const key = tabKey(spaceId, terminal);
  useLayoutEffect(() => {
    const treeElement = tree.current;
    if (!stage || !treeElement) return;
    const root: LayoutNode = { id: paneId, type: "block" };
    stage.setTab(key, {
      root,
      expanded: undefined,
      presented: true,
      element: treeElement,
    });
    stage.registerLeaf(key, paneId, leaf.current);
    return () => {
      stage.registerLeaf(key, paneId, null);
      stage.removeTab(key);
    };
  }, [stage, key, paneId]);
  return (
    <div
      ref={setElement}
      className="workbench-stage terminal-peek-stage"
      data-canvas-stage={stage ? "" : undefined}
    >
      <div
        ref={tree}
        className="workbench-tree"
        data-scene-space={spaceId}
        data-scene-tab={terminal}
        data-engine-layout=""
      >
        <div ref={leaf} className="layout-leaf" data-layout-pane={paneId}>
          {children}
        </div>
      </div>
    </div>
  );
}
