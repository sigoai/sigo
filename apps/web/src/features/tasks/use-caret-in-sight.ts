import { useEffect, type RefObject } from "react";

const ROOM_PX = 8;

/** Where the caret stands. On an empty line the browser gives its range no box, and the line has one. */
function caretBox(selection: Selection): DOMRect | undefined {
  const box = selection.getRangeAt(0).getBoundingClientRect();
  if (box.height > 0) return box;
  const { anchorNode, anchorOffset } = selection;
  const line = anchorNode?.childNodes[anchorOffset] ?? anchorNode;
  const element = line instanceof Element ? line : line?.parentElement;
  return element?.getBoundingClientRect();
}

/**
 * Keeps the caret above what lies over the end of a page that scrolls, whose height is its `scroll-padding-bottom`. An
 * editor only knows the edge of the page, so a person would go on to write where nothing is seen.
 */
export function useCaretInSight(scroller: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let frame = 0;
    // Somebody who scrolled away from the caret and presses something else is not taken back to it.
    let isWriting = false;
    const onWrite = () => {
      isWriting = true;
    };
    const onPointer = () => {
      isWriting = false;
      cancelAnimationFrame(frame);
    };
    function look() {
      const page = scroller.current;
      const selection = document.getSelection();
      const focused = document.activeElement;
      if (!page || !selection?.isCollapsed || selection.rangeCount === 0) return;
      if (!(focused instanceof HTMLElement && focused.isContentEditable && page.contains(focused)))
        return;
      const covered = Number.parseFloat(getComputedStyle(page).scrollPaddingBottom) || 0;
      if (covered === 0) return;
      const end = page.getBoundingClientRect().bottom - covered - ROOM_PX;
      const hidden = (caretBox(selection)?.bottom ?? 0) - end;
      if (hidden > 0) page.scrollTop += hidden;
    }
    function onSelection() {
      cancelAnimationFrame(frame);
      if (!isWriting) return;
      // The editor scrolls first.
      frame = requestAnimationFrame(look);
    }
    const writes = ["keydown", "beforeinput"] as const;
    const points = ["pointerdown", "mousedown", "wheel"] as const;
    for (const type of writes) document.addEventListener(type, onWrite, true);
    for (const type of points)
      document.addEventListener(type, onPointer, { capture: true, passive: true });
    document.addEventListener("selectionchange", onSelection);
    return () => {
      cancelAnimationFrame(frame);
      for (const type of writes) document.removeEventListener(type, onWrite, true);
      for (const type of points) document.removeEventListener(type, onPointer, true);
      document.removeEventListener("selectionchange", onSelection);
    };
  }, [scroller]);
}
