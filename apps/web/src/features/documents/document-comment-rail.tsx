import type { ResolvedDocumentComment } from "@sigo/collab/schema";
import { uuidv7 } from "@sigo/workspaces/contract";
import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useRef } from "react";

import { cn } from "../../ui/index.ts";
import { CommentBody } from "../comments/comment-body.tsx";
import { CommentComposer } from "../comments/comment-composer.tsx";
import type { DocumentComments, DocumentCard } from "./document-comments.ts";

interface RailProps {
  comments: DocumentComments;
  editor: Editor;
  ranges: ReadonlyMap<string, ResolvedDocumentComment>;
}

function DocumentThread({
  card,
  comments,
  range,
}: {
  card: DocumentCard;
  comments: DocumentComments;
  range: ResolvedDocumentComment | undefined;
}) {
  const { id, thread, draft } = card;
  const selected = comments.selected === id;
  const reply = () => draft ?? { id: uuidv7(), threadId: id, anchor: card.anchor, text: "" };
  return (
    <section
      aria-label={
        thread
          ? `Comments, started by ${thread.comments[0]?.authorName ?? "Member"}`
          : "New comment"
      }
      data-card={id}
      aria-current={selected}
      onFocus={() => comments.select(id)}
      onClick={() => comments.select(id)}
      className={cn(
        "absolute left-0 w-full rounded-card border bg-surface-popover p-3 text-body text-fg shadow-rest",
        selected ? "z-10 border-line-control shadow-composer" : "border-line",
      )}
    >
      {range && range.state !== "anchored" && (
        <div className="mb-2 text-label wrap-anywhere text-fg-subtle">
          {card.anchor.quote ? (
            <>
              These words are gone: <s>{card.anchor.quote}</s>
            </>
          ) : (
            "This part is gone."
          )}
        </div>
      )}
      {thread?.comments.map((comment) => (
        <div key={comment.id} className="mb-2">
          <div className="mb-1 flex items-center gap-2">
            <strong className="font-medium">{comment.authorName ?? "Former member"}</strong>
            <time
              className="text-label text-fg-muted"
              dateTime={new Date(comment.createdAt).toISOString()}
            >
              {new Date(comment.createdAt).toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })}
            </time>
          </div>
          {comment.body ? <CommentBody markdown={comment.body} /> : "Comment deleted"}
        </div>
      ))}
      {thread || draft ? (
        <CommentComposer
          key={thread ? "reply" : "new"}
          label={thread ? "Reply" : "Add a comment"}
          submitLabel={thread ? "Reply" : "Comment"}
          value={draft?.text ?? ""}
          autoFocus={!thread && selected}
          onValueChange={(text) => {
            if (thread && !text) {
              if (draft) comments.discard(draft.id);
              return;
            }
            comments.write({ ...reply(), text });
          }}
          onSubmit={(body) => comments.send(reply(), body)}
          onCancel={draft ? () => comments.discard(draft.id) : undefined}
          problem={draft?.problem}
        />
      ) : null}
    </section>
  );
}

export function DocumentCommentRail({ comments, editor, ranges }: RailProps) {
  const rail = useRef<HTMLElement>(null);
  const { selected } = comments;
  useLayoutEffect(() => {
    const root = rail.current;
    if (!root || editor.isDestroyed) return;
    const cards = Array.from(root.querySelectorAll<HTMLElement>("[data-card]"));
    const layout = () => {
      if (editor.isDestroyed) return;
      const origin = root.getBoundingClientRect().top;
      const end = editor.view.dom.getBoundingClientRect().bottom - origin + 12;
      const entries = cards
        .map((card) => {
          const id = card.dataset.card ?? "";
          const range = ranges.get(id);
          const at =
            range && range.state !== "detached" && range.from <= editor.state.doc.content.size
              ? editor.view.coordsAtPos(range.from).top - origin
              : end;
          return { card, id, top: Math.max(36, at), height: card.offsetHeight + 8 };
        })
        .sort((a, b) => a.top - b.top);
      // Equal end positions retain the discussion's creation order. Selecting a detached
      // card must not pull earlier detached cards back into the body.
      const active =
        selected && ranges.get(selected)?.state !== "detached"
          ? entries.findIndex((entry) => entry.id === selected)
          : -1;
      // Fit earlier cards above the selected words, then push neighbors down only as far as needed.
      for (let i = active - 1; i >= 0; i--) {
        const entry = entries[i]!;
        entry.top = Math.min(entry.top, entries[i + 1]!.top - entry.height);
      }
      let next = 36;
      for (const entry of entries) {
        const top = Math.max(entry.top, next);
        entry.card.style.top = `${top}px`;
        next = top + entry.height;
      }
      root.style.height = `${next}px`;
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(editor.view.dom);
    if (root.previousElementSibling) observer.observe(root.previousElementSibling);
    cards.forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [editor, ranges, selected, comments.cards]);
  useLayoutEffect(() => {
    if (!selected) return;
    rail.current
      ?.querySelector<HTMLElement>('[aria-current="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <aside ref={rail} aria-label="Comments" className="relative w-58 shrink-0">
      <div className="text-label font-medium text-fg-muted">Open</div>
      {!comments.cards.length && (
        <div className="mt-3 text-body text-fg-muted">Select text or a block to comment.</div>
      )}
      {comments.cards.map((card) => (
        <DocumentThread key={card.id} card={card} comments={comments} range={ranges.get(card.id)} />
      ))}
    </aside>
  );
}
