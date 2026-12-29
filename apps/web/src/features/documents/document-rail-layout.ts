import type { ResolvedDocumentComment } from "@sigo/collab/schema";
import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useRef, useState } from "react";

import type { DocumentComments } from "./document-comments.ts";

const FIRST = 36;
const GAP = 8;

export function useDocumentRailLayout(
  editor: Editor,
  { cards, selected, narrow }: DocumentComments,
  ranges: ReadonlyMap<string, ResolvedDocumentComment>,
) {
  const rail = useRef<HTMLElement>(null);
  const activated = useRef<string | null>(null);
  const [visible, setVisible] = useState<readonly string[]>([]);
  const heights = useRef(new Map<string, number>());
  const offsets = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    const root = rail.current;
    const page = root?.closest("article");
    if (!root || !page || editor.isDestroyed) return;
    const nodes = new Map(
      Array.from(
        root.querySelectorAll<HTMLElement>("[data-place]"),
        (node) => [node.dataset.place, node] as const,
      ),
    );
    const ordered = cards
      .map(({ id }) => {
        const range = ranges.get(id);
        return { id, from: range && range.state !== "detached" ? range.from : Infinity };
      })
      .sort((a, b) => a.from - b.from);

    function layout() {
      if (!root || !page || editor.isDestroyed) return;
      const view = page.getBoundingClientRect();
      const origin = root.getBoundingClientRect().top;
      const end = editor.view.dom.getBoundingClientRect().bottom - origin + 12;
      const min = view.top - origin - view.height;
      const max = view.bottom - origin + view.height;
      const size = editor.state.doc.content.size;
      // Scroll only mounts the viewport and one screen on either side. Reserve
      // measured heights when a thread leaves, and estimate unseen threads.
      for (const [id, node] of nodes)
        if (id && !narrow) heights.current.set(id, node.offsetHeight + GAP);
      // A jump to the end of a long Document must not read coordinates for
      // every preceding range. Locate the first nearby anchor by document order.
      let first = 0;
      let limit = ordered.length;
      if (min > FIRST) {
        while (first < limit) {
          const middle = Math.floor((first + limit) / 2);
          const { from, id } = ordered[middle]!;
          const top = from > size ? end : editor.view.coordsAtPos(from).top - origin;
          offsets.current.set(id, top);
          if (top < min) first = middle + 1;
          else limit = middle;
        }
      }
      let floor = FIRST;
      const entries = ordered.map(({ id, from }, index) => {
        const height = narrow ? FIRST : (heights.current.get(id) ?? 160);
        let top = offsets.current.get(id) ?? FIRST;
        if (from > size) top = end;
        else if (id === selected || (floor <= max && index >= first - 1)) {
          top = editor.view.coordsAtPos(from).top - origin;
          offsets.current.set(id, top);
        }
        floor = Math.max(floor, top) + height;
        return { id, top, height };
      });
      const active =
        !narrow && selected && ranges.get(selected)?.state !== "detached"
          ? entries.findIndex((entry) => entry.id === selected)
          : -1;
      if (active >= 0) entries[active]!.top = Math.max(FIRST, entries[active]!.top);
      for (let i = active - 1; i >= 0; i--) {
        const entry = entries[i]!;
        entry.top = Math.min(entry.top, entries[i + 1]!.top - entry.height);
      }
      // At the top of the page some predecessors simply cannot fit above
      // the selected card. Keep the card at its words and flow those below.
      if (active > 0 && entries[0]!.top < FIRST) {
        const overflow = entries.splice(
          0,
          entries.findIndex((entry) => entry.top >= FIRST),
        );
        entries.splice(active + 1 - overflow.length, 0, ...overflow);
      }
      const windowIds: string[] = [];
      let next = FIRST;
      for (const { id, top, height } of entries) {
        const at = Math.max(next, top);
        next = at + height;
        const node = nodes.get(id);
        if (node) node.style.top = `${at}px`;
        if ((at <= max && next >= min) || id === selected || node?.contains(document.activeElement))
          windowIds.push(id);
      }
      root.style.height = `${next}px`;
      setVisible((before) =>
        before.length === windowIds.length && before.every((id, i) => id === windowIds[i])
          ? before
          : windowIds,
      );
    }
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(editor.view.dom);
    observer.observe(page);
    if (root.previousElementSibling) observer.observe(root.previousElementSibling);
    for (const node of nodes.values()) observer.observe(node);
    page.addEventListener("scroll", layout);
    return () => {
      observer.disconnect();
      page.removeEventListener("scroll", layout);
    };
  }, [cards, editor, narrow, ranges, selected, visible]);

  useLayoutEffect(() => {
    const fromCard = activated.current === selected;
    activated.current = null;
    if (!selected || fromCard) return;
    rail.current
      ?.querySelector<HTMLElement>('[data-place][aria-current="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selected, narrow]);

  function activate(id: string) {
    const page = rail.current?.closest("article");
    const range = ranges.get(id);
    if (
      !page ||
      !range ||
      range.state === "detached" ||
      editor.isDestroyed ||
      range.from > editor.state.doc.content.size
    )
      return;
    if (id !== selected) activated.current = id;
    const box = page.getBoundingClientRect();
    const words = editor.view.coordsAtPos(range.from);
    if (words.top < box.top || words.bottom > box.bottom)
      page.scrollTop += words.top - box.top - box.height / 3;
  }
  return { rail, visible, activate };
}
