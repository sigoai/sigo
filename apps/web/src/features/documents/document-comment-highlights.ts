import type { CollabDocumentSession } from "@sigo/collab/client";
import {
  createDocumentCommentResolver,
  type DocumentCommentPosition,
  type ResolvedDocumentComment,
} from "@sigo/collab/schema";
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { useEffectEvent, useLayoutEffect, useState, type RefObject } from "react";

import { isComposingKey } from "../../ui/lib/editor-keyboard.ts";
import type { DocumentComments } from "./document-comments.ts";

const marks = new PluginKey<DecorationSet>("documentComments");
export const documentCommentHighlights = Extension.create({
  name: "documentComments",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: marks,
        state: {
          init: () => DecorationSet.empty,
          apply(transaction, before) {
            const next: unknown = transaction.getMeta(marks);
            return next instanceof DecorationSet
              ? next
              : before.map(transaction.mapping, transaction.doc);
          },
        },
        props: { decorations: (state) => marks.getState(state) },
      }),
    ];
  },
});

function selection(editor: Editor) {
  const range = window.getSelection();
  if (
    !range ||
    range.isCollapsed ||
    !editor.view.dom.contains(range.anchorNode) ||
    !editor.view.dom.contains(range.focusNode)
  )
    return null;
  const dom = range.getRangeAt(0);
  const from = editor.view.posAtDOM(dom.startContainer, dom.startOffset);
  const to = editor.view.posAtDOM(dom.endContainer, dom.endOffset);
  return from < to ? { from, to } : null;
}

export function useDocumentCommentMarks(
  editor: Editor | null,
  session: CollabDocumentSession,
  comments: DocumentComments | null,
  container: RefObject<HTMLDivElement | null>,
) {
  const [offer, setOffer] = useState<{
    from: number;
    to: number;
    left: number;
    top: number;
  } | null>(null);
  const [recovered] = useState(
    () => new WeakMap<DocumentCommentPosition, DocumentCommentPosition>(),
  );
  const [ranges, setRanges] = useState<Map<string, ResolvedDocumentComment>>(new Map());
  function begin(from: number, to: number) {
    if (!editor || !comments) return;
    const binding = createDocumentCommentResolver(
      session.document,
      session.getGeneration() ?? 1,
      editor.schema,
    );
    if (!binding.doc.eq(editor.state.doc)) return;
    const anchor = binding.capture(from, to);
    if (anchor) {
      comments.start(anchor);
      setOffer(null);
    }
  }

  const startSelection = useEffectEvent(begin);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !comments) return;
    const root = editor.view.dom;
    function updateOffer() {
      if (!editor || editor.isDestroyed || !container.current) return;
      const range = selection(editor);
      if (!range || editor.view.composing) {
        setOffer(null);
        return;
      }
      const rect = container.current.getBoundingClientRect();
      const at = editor.view.coordsAtPos(range.from);
      setOffer({
        ...range,
        left: Math.max(0, Math.min(rect.width - 120, at.left - rect.left)),
        top: at.top - rect.top - 38,
      });
    }
    function shortcut(event: KeyboardEvent) {
      if (
        !editor ||
        editor.isDestroyed ||
        isComposingKey(event) ||
        event.code !== "KeyM" ||
        !event.altKey ||
        !(event.ctrlKey || event.metaKey)
      )
        return;
      const range = selection(editor);
      if (!range) return;
      event.preventDefault();
      startSelection(range.from, range.to);
    }
    function pick(event: MouseEvent) {
      const id =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-document-thread]")?.dataset.documentThread
          : undefined;
      if (id && window.getSelection()?.isCollapsed) {
        comments?.select(id);
        comments?.toggle(true);
      }
    }
    document.addEventListener("selectionchange", updateOffer);
    document.addEventListener("keydown", shortcut, true);
    root.addEventListener("click", pick);
    return () => {
      document.removeEventListener("selectionchange", updateOffer);
      document.removeEventListener("keydown", shortcut, true);
      root.removeEventListener("click", pick);
    };
  }, [editor, comments, container]);

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    function redraw() {
      if (!editor || editor.isDestroyed) return;
      const { doc, tr } = editor.state;
      if (!comments?.cards.length && !marks.getState(editor.state)?.find().length) return;
      const next = new Map<string, ResolvedDocumentComment>();
      const decorations: Decoration[] = [];
      if (comments?.cards.length) {
        const binding = createDocumentCommentResolver(
          session.document,
          session.getGeneration() ?? 1,
          editor.schema,
        );
        if (!binding.doc.eq(doc)) return;
        for (const card of comments.cards) {
          const range = binding.resolve(card.anchor, recovered);
          next.set(card.id, range);
          if (range.state !== "anchored") continue;
          const { from, to } = range;
          const attrs = {
            role: "mark",
            "data-document-thread": card.id,
            class:
              comments.selected === card.id
                ? "cursor-pointer rounded-inner bg-fg/24"
                : "cursor-pointer rounded-inner bg-fill-strong",
          };
          const node = doc.nodeAt(from);
          decorations.push(
            node?.isBlock && node.nodeSize === to - from
              ? Decoration.node(from, to, attrs)
              : Decoration.inline(from, to, attrs),
          );
        }
      }
      setRanges(next);
      editor.view.dispatch(
        tr.setMeta(marks, DecorationSet.create(doc, decorations)).setMeta("addToHistory", false),
      );
    }
    redraw();
    editor.on("update", redraw);
    return () => {
      editor.off("update", redraw);
    };
  }, [editor, session, comments, recovered]);
  return { offer: comments ? offer : null, begin: comments ? begin : undefined, ranges };
}
