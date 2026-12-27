import {
  MAX_EXPLAINER_COMMENT_LENGTH,
  type ExplainerCommentAnswerAttribution,
  type ExplainerCommentThread,
  type SelectionLocation,
} from "@sigo/explainers/contract";
import { ArrowUp, Check, Quote } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { Button, cn } from "../../ui/index.ts";
import { agentDisplayName } from "./explainer-follow-up-threads.tsx";
import type { useExplainerComments } from "./use-explainer-comments.ts";

function commentAuthorLabel(
  authorName: string,
  answeredBy?: ExplainerCommentAnswerAttribution,
  isOwn?: boolean,
): string {
  if (!answeredBy) return authorName;
  const agent = agentDisplayName(answeredBy === "agent" ? undefined : answeredBy);
  return `${isOwn ? "You" : authorName}, with ${agent}\u2019s answer`;
}

export function ExplainerCommentComposer({
  workspaceName,
  onSubmit,
  pending,
  failed,
}: {
  workspaceName: string;
  onSubmit: (text: string) => void;
  pending: boolean;
  failed: boolean;
}) {
  const audienceId = useId();
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (event.nativeEvent.isTrusted && text.trim() && !pending) onSubmit(text);
  }
  return (
    <form
      aria-label="Write a comment"
      onSubmit={submit}
      className="grid w-105 max-w-full gap-2 rounded-panel bg-surface-popover p-3 text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
    >
      <textarea
        aria-label="Comment"
        aria-describedby={audienceId}
        placeholder="Comment on this selection"
        className="w-full resize-none bg-transparent text-body outline-none"
        rows={2}
        maxLength={MAX_EXPLAINER_COMMENT_LENGTH}
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        ref={input}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-label">Comment</span>
        <div className="flex items-center gap-2">
          <span id={audienceId} className="text-label text-fg-muted">
            {workspaceName} can read this
          </span>
          <Button
            type="submit"
            variant="primary"
            size="small"
            iconOnly
            aria-label="Post comment"
            disabled={pending || !text.trim()}
          >
            <ArrowUp aria-hidden="true" />
          </Button>
        </div>
      </div>
      {failed && (
        <p role="alert" className="m-0 text-label leading-4.5">
          Could not post the comment.
        </p>
      )}
    </form>
  );
}

export function ExplainerCommentThreads({
  workspaceName,
  comments,
  marks,
  version,
  onAskAgent,
}: {
  workspaceName: string;
  comments: ReturnType<typeof useExplainerComments>;
  marks: ReadonlyMap<string, SelectionLocation> | undefined;
  version: number;
  onAskAgent?: ((threads: ExplainerCommentThread[]) => void) | undefined;
}) {
  const [selection, setSelection] = useState<string>();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const open = selection ?? comments.items[0]?.id;
  const unresolved = comments.items.filter((item) => item.resolvedAt === null);
  const resolved = comments.items.filter((item) => item.resolvedAt !== null);
  const validSelectedSet = new Set(
    selectedIds.filter((threadId) => unresolved.some((item) => item.id === threadId)),
  );
  const selectedThreads = unresolved.filter((item) => validSelectedSet.has(item.id));
  const { mutation } = comments;
  function toggleSelected(threadId: string) {
    setSelectedIds((prior) =>
      prior.includes(threadId) ? prior.filter((id) => id !== threadId) : [...prior, threadId],
    );
  }
  function render(item: ExplainerCommentThread) {
    return (
      <CommentThread
        key={item.id}
        item={item}
        open={open === item.id}
        lost={Boolean(marks && !marks.has(item.id))}
        displayedVersion={version}
        toggle={() => setSelection(open === item.id ? "" : item.id)}
        pending={mutation.isPending}
        resolve={() => mutation.mutate({ kind: "resolve", threadId: item.id })}
        send={(id, text, onSuccess) =>
          mutation.mutate({ kind: "reply", id, text, threadId: item.id }, { onSuccess })
        }
        onAskAgent={
          onAskAgent && item.resolvedAt === null
            ? () => {
                setSelectedIds([]);
                onAskAgent([item]);
              }
            : undefined
        }
        canSelectForMerge={Boolean(onAskAgent && item.resolvedAt === null && unresolved.length > 1)}
        selectedForMerge={validSelectedSet.has(item.id)}
        onToggleSelectForMerge={() => toggleSelected(item.id)}
      />
    );
  }
  return (
    <>
      <p className="my-2 text-label leading-4.5 text-fg-muted">
        Everyone in {workspaceName} can read and reply.
      </p>
      {onAskAgent && selectedThreads.length > 1 && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-card bg-fill-selected p-2.5 text-label leading-4.5">
          <span>{selectedThreads.length} comments selected</span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="small"
              variant="primary"
              onClick={() => {
                const chosen = selectedThreads;
                setSelectedIds([]);
                onAskAgent(chosen);
              }}
            >
              Ask agent about {selectedThreads.length} comments
            </Button>
            <Button type="button" size="small" variant="ghost" onClick={() => setSelectedIds([])}>
              Clear
            </Button>
          </div>
        </div>
      )}
      {(comments.failed || mutation.isError) && (
        <p role="status" className="text-label leading-4.5 text-fg-muted">
          Could not load or update comments.
        </p>
      )}
      {!comments.items.length && !comments.failed && (
        <p className="text-body text-fg-muted">
          {comments.pending ? "Opening comments" : "Select text or a diagram to leave a comment."}
        </p>
      )}
      {unresolved.map(render)}
      {resolved.length > 0 && (
        <details className="text-label leading-4.5 text-fg-muted">
          <summary className="cursor-pointer py-2">{resolved.length} resolved</summary>
          {resolved.map(render)}
        </details>
      )}
    </>
  );
}

function CommentThread({
  item,
  open,
  lost,
  displayedVersion,
  pending,
  toggle,
  resolve,
  send,
  onAskAgent,
  canSelectForMerge,
  selectedForMerge,
  onToggleSelectForMerge,
}: {
  item: ExplainerCommentThread;
  open: boolean;
  lost: boolean;
  displayedVersion: number;
  pending: boolean;
  toggle: () => void;
  resolve: () => void;
  send: (id: string, text: string, onSuccess: () => void) => void;
  onAskAgent?: (() => void) | undefined;
  canSelectForMerge: boolean;
  selectedForMerge: boolean;
  onToggleSelectForMerge: () => void;
}) {
  const firstAuthor = item.messages[0]?.authorName ?? "Workspace member";
  return (
    <article
      className={cn(
        "mb-2 grid gap-2 rounded-panel p-3",
        selectedForMerge ? "bg-fill-selected ring-1 ring-line-focus" : "bg-fill-faint",
      )}
      aria-label="Comment thread"
      data-comment-thread-id={item.id}
    >
      <div className="flex items-start gap-1.5 text-label text-fg-muted">
        {canSelectForMerge && (
          <input
            type="checkbox"
            checked={selectedForMerge}
            onChange={onToggleSelectForMerge}
            aria-label={`Select ${firstAuthor}'s comment to combine`}
            className="mt-0.5 shrink-0"
          />
        )}
        <Quote aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="min-w-0 flex-1 text-start wrap-anywhere"
        >
          <span className={cn(lost && "line-through")}>{item.anchor.quote}</span>
          {item.addressedInVersion !== null ? (
            <span className="ms-1.5 font-medium whitespace-nowrap text-fg">
              Addressed in v{item.addressedInVersion}
            </span>
          ) : (
            (lost || item.version !== displayedVersion) && (
              <span className="ms-1 whitespace-nowrap">From v{item.version}</span>
            )
          )}
        </button>
        {item.canResolve && item.resolvedAt === null && (
          <Button
            type="button"
            size="small"
            variant="ghost"
            iconOnly
            aria-label="Resolve"
            disabled={pending}
            onClick={resolve}
          >
            <Check aria-hidden="true" />
          </Button>
        )}
      </div>
      {open && (
        <>
          {item.messages.map((message) => (
            <div key={message.id} className="grid gap-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-body font-medium">
                  {commentAuthorLabel(message.authorName, message.answeredBy, message.isOwn)}
                </span>
                <time
                  dateTime={new Date(message.createdAt).toISOString()}
                  className="text-label text-fg-muted"
                >
                  {new Date(message.createdAt).toLocaleTimeString(undefined, {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
              </div>
              <p className="m-0 text-body wrap-anywhere whitespace-pre-wrap">{message.text}</p>
            </div>
          ))}
          {onAskAgent && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button type="button" size="small" variant="secondary" onClick={onAskAgent}>
                Ask agent
              </Button>
              <span className="text-label text-fg-subtle">You can edit it before sending</span>
            </div>
          )}
          {item.resolvedAt === null && <CommentReply pending={pending} send={send} />}
        </>
      )}
    </article>
  );
}

function CommentReply({
  pending,
  send,
}: Pick<Parameters<typeof CommentThread>[0], "pending" | "send">) {
  const [reply, setReply] = useState("");
  const [id, setId] = useState<string>();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!event.nativeEvent.isTrusted || !reply.trim() || pending) return;
    const nextId = id ?? crypto.randomUUID();
    setId(nextId);
    send(nextId, reply, () => {
      setReply("");
      setId(undefined);
    });
  }
  return (
    <form
      className="flex items-end gap-1.5 rounded-inner bg-surface-popover p-1.5"
      onSubmit={submit}
    >
      <textarea
        aria-label="Reply"
        placeholder="Reply..."
        className="min-w-0 flex-1 resize-y bg-transparent text-label leading-4.5"
        rows={1}
        maxLength={MAX_EXPLAINER_COMMENT_LENGTH}
        value={reply}
        onChange={(event) => {
          setReply(event.currentTarget.value);
          setId(undefined);
        }}
      />
      <Button
        type="submit"
        size="small"
        variant="ghost"
        iconOnly
        aria-label="Send reply"
        disabled={pending || !reply.trim()}
      >
        <ArrowUp aria-hidden="true" />
      </Button>
    </form>
  );
}
