import type { LayoutNode } from "@sigo/layout/contract";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { tabKey } from "./canvas-stage.ts";
import { useCanvasStage } from "./use-canvas-stage.ts";

// Terminal Peek uses a one-pane stage with the workbench layout engine and its canvas.

const PEEK_SPACE = "terminal-peek";
const PEEK_PANE = "terminal-peek";
const PEEK_ROOT: LayoutNode = { id: PEEK_PANE, type: "block" };

export function SingleTerminalStage({
  terminal,
  children,
}: {
  /** Switching the Peek terminal swaps the stage's tab key. */
  terminal: string;
  children: ReactNode;
}) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const stage = useCanvasStage(element);
  const tree = useRef<HTMLDivElement>(null);
  const leaf = useRef<HTMLDivElement>(null);
  const key = tabKey(PEEK_SPACE, terminal);
  useLayoutEffect(() => {
    const treeElement = tree.current;
    if (!stage || !treeElement) return;
    stage.setTab(key, {
      root: PEEK_ROOT,
      expanded: undefined,
      presented: true,
      element: treeElement,
    });
    stage.registerLeaf(key, PEEK_PANE, leaf.current);
    return () => {
      stage.registerLeaf(key, PEEK_PANE, null);
      stage.removeTab(key);
    };
  }, [stage, key]);
  return (
    <div
      ref={setElement}
      className="workbench-stage terminal-peek-stage"
      data-canvas-stage={stage ? "" : undefined}
    >
      <div
        ref={tree}
        className="workbench-tree"
        data-scene-space={PEEK_SPACE}
        data-scene-tab={terminal}
        data-engine-layout=""
      >
        <div ref={leaf} className="layout-leaf" data-layout-pane={PEEK_PANE}>
          {children}
        </div>
      </div>
    </div>
  );
}
