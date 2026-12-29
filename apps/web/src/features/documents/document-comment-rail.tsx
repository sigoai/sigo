import type { ResolvedDocumentComment } from "@sigo/collab/schema";
import { createFollowers } from "@sigo/comments/client";
import { useStore } from "@sigo/state/react";
import { taskStatusesCollectionDescriptor } from "@sigo/tasks/client";
import type { Editor } from "@tiptap/core";
import { Check } from "lucide-react";
import { useLayoutEffect, useRef, useMemo } from "react";

import { cn } from "../../ui/index.ts";
import { CommentReferencesContext } from "../comments/comment-references.ts";
import { TaskCommentField } from "../tasks/task-comment-field.tsx";
import type { TaskCommentReader } from "../tasks/task-comment-thread.tsx";
import { TaskCommentArticle } from "../tasks/task-comment.tsx";
import { useCommentReader } from "../tasks/use-comment-reader.ts";
import { useTaskCommentReferences } from "../tasks/use-task-comment-references.ts";
import { useTaskThreadResolution } from "../tasks/use-task-thread-resolution.ts";
import { useWorkspaceTasksSession } from "../tasks/workspace-tasks-sync-context.tsx";
import { useDocumentCommentNavigation } from "./document-comment-navigation.ts";
import type { DocumentComments, DocumentCard } from "./document-comments.ts";
import { DocumentFollowButton } from "./document-follow-button.tsx";

interface RailProps {
  comments: DocumentComments;
  editor: Editor;
  ranges: ReadonlyMap<string, ResolvedDocumentComment>;
}

function DocumentThread({
  card,
  comments,
  reader,
  lit,
  range,
}: {
  card: DocumentCard;
  comments: DocumentComments;
  reader: TaskCommentReader;
  lit: string | undefined;
  range: ResolvedDocumentComment | undefined;
}) {
  const { id, thread, target } = card;
  const selected = comments.selected === id;

  const actions = useTaskThreadResolution(reader.canPost);
  const root = thread?.comments[0];
  const toggle = thread && root && actions(root, thread)[0];
  const control = toggle && (
    <button
      type="button"
      aria-label={toggle.label}
      title={toggle.label}
      className="ml-auto flex h-6 min-w-6 cursor-pointer items-center justify-center rounded-capsule text-fg-muted hover:bg-fill-hover"
      onClick={toggle.onSelect}
    >
      {thread?.resolution ? "Reopen" : <Check className="size-3.5" />}
    </button>
  );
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
      {thread?.resolution && (
        <div className="flex items-center justify-between text-label text-fg-subtle">
          <span>
            Resolved by {thread.resolution.resolvedByName ?? "Member"},{" "}
            {new Date(thread.resolution.resolvedAt).toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
            })}
          </span>
          {control}
        </div>
      )}
      {thread?.comments.map((comment) => (
        <TaskCommentArticle
          key={comment.id}
          comment={comment}
          thread={thread}
          reader={reader}
          pointed={lit === comment.id ? { id: lit, lit: true, whole: true } : undefined}
          resolve={!thread.resolution && comment === root && control}
          settledBy={
            thread.resolution?.conclusionId === comment.id
              ? (thread.resolution.resolvedByName ?? "Member")
              : undefined
          }
        />
      ))}
      <TaskCommentField
        key={target}
        drafts={reader.drafts}
        target={target}
        taskId={comments.documentId}
        label={thread ? "Reply" : "Add a comment"}
        submitLabel={thread ? "Reply" : "Comment"}
        canPost={reader.canPost}
        autoFocus={!thread && selected}
        onPost={(body) => comments.send(target, body)}
        onCancel={
          thread
            ? undefined
            : () => {
                reader.drafts.uploads.stop(target);
                reader.drafts.discard(target);
              }
        }
      />
    </section>
  );
}

export function DocumentCommentRail({ comments, editor, ranges }: RailProps) {
  const reader = useCommentReader({ id: comments.documentId }, comments.now);
  const { session } = useWorkspaceTasksSession();
  const statuses = useStore(
    session.getCollection(taskStatusesCollectionDescriptor),
    (state) => state,
  );
  const { documentId } = comments;
  const followers = useMemo(
    () => createFollowers(session, { kind: "document", id: documentId }),
    [session, documentId],
  );
  const accountIds = useStore(followers, (state) => state.accountIds);
  const references = useTaskCommentReferences(undefined, comments.threads, statuses, accountIds);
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
  const lit = useDocumentCommentNavigation(rail, comments, session);
  return (
    <CommentReferencesContext value={references}>
      <aside ref={rail} aria-label="Comments" className="relative w-58 shrink-0">
        <div role="group" aria-label="Show threads" className="flex gap-0.5">
          {[false, true].map((resolved) => (
            <button
              type="button"
              key={String(resolved)}
              aria-pressed={comments.resolved === resolved}
              onClick={() => {
                comments.select(null);
                comments.setResolved(resolved);
              }}
              className="h-7 cursor-pointer rounded-capsule px-2.5 text-label text-fg-muted hover:bg-fill-hover aria-pressed:bg-fill-selected aria-pressed:font-semibold aria-pressed:text-fg"
            >
              {resolved ? "Resolved" : "Open"}
            </button>
          ))}
          <DocumentFollowButton documentId={comments.documentId} />
        </div>
        {!comments.cards.length && (
          <div className="mt-3 text-body text-fg-muted">
            {comments.resolved ? "No resolved threads." : "Select text or a block to comment."}
          </div>
        )}
        {comments.cards.map((card) => (
          <DocumentThread
            lit={lit}
            reader={reader}
            key={card.id}
            card={card}
            comments={comments}
            range={ranges.get(card.id)}
          />
        ))}
      </aside>
    </CommentReferencesContext>
  );
}
