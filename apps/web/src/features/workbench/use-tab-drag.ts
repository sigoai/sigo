import { useEffect, useRef, useState, type PointerEvent } from "react";

import { followDrag } from "./pointer-drag.ts";
import { tabDropIndex, type TabItem } from "./tab-strip-model.ts";

export interface TabDrop {
  readonly tabId: string;
  readonly side: "before" | "after";
}

/** The tab under the pointer and the half of it. The strip of another Space is never on the page. */
function tabAt(x: number, y: number): TabDrop | undefined {
  const tab = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-slot="layout-tab"]');
  const tabId = tab?.dataset["tabId"];
  if (!tab || !tabId) return undefined;
  const { left, width } = tab.getBoundingClientRect();
  return { tabId, side: x < left + width / 2 ? "before" : "after" };
}

/** Moves a tab by its name. The line shows where it goes; nothing moves before it is let go. */
export function useTabDrag(
  tabs: readonly TabItem[],
  onMove: (tabId: string, index: number) => void,
): {
  readonly dragged: string | undefined;
  readonly drop: TabDrop | undefined;
  readonly press: (event: PointerEvent<HTMLElement>, tabId: string) => void;
} {
  const [drag, setDrag] = useState<{ tabId: string; drop: TabDrop | undefined }>();
  // The tabs may change on the way, so the drop asks for the newest.
  const latest = useRef({ tabs, onMove });
  useEffect(() => {
    latest.current = { tabs, onMove };
  }, [tabs, onMove]);
  const stop = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stop.current?.(), []);

  function press(event: PointerEvent<HTMLElement>, tabId: string) {
    const indexOf = (drop: TabDrop) =>
      tabDropIndex(latest.current.tabs, tabId, drop.tabId, drop.side === "after");
    let drop: TabDrop | undefined;
    stop.current?.();
    stop.current = followDrag(event, {
      onMove: ({ x, y }) => {
        const at = tabAt(x, y);
        drop = at && indexOf(at) !== undefined ? at : undefined;
        setDrag((last) =>
          last && last.drop?.tabId === drop?.tabId && last.drop?.side === drop?.side
            ? last
            : { tabId, drop },
        );
      },
      onCancel: () => setDrag(undefined),
      onDrop: () => {
        setDrag(undefined);
        const index = drop && indexOf(drop);
        if (index !== undefined) latest.current.onMove(tabId, index);
      },
    });
  }
  return { dragged: drag?.tabId, drop: drag?.drop, press };
}
