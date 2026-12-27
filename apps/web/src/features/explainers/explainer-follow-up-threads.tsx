import type { FollowUp } from "@sigo/explainers/contract";
import { Check, Clock, GitBranch, Quote } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { Button, cn } from "../../ui/index.ts";
import { explainerShortDate } from "./explainer-deletion.tsx";
import {
  agentDisplayName,
  AgentTurnMessage,
  FollowUpOutcome,
  responderLabel,
} from "./explainer-follow-up-outcome.tsx";
import type { FollowUpComputer } from "./use-explainer-follow-ups.ts";

export { agentDisplayName, responderLabel } from "./explainer-follow-up-outcome.tsx";

export function FollowUpThreads({
  items,
  computers,
  marks,
  focusedFollowUpId,
  originAgent,
  withdraw,
  renderRetarget,
  openVersion,
  onReply,
  canReply,
  onPostToComment,
  postCommentPending,
  failed,
  errorMessage,
  pending,
}: {
  items: FollowUp[];
  computers: FollowUpComputer[];
  marks: ReadonlyMap<string, unknown> | undefined;
  focusedFollowUpId?: string | undefined;
  originAgent?: "claude-code" | "codex" | undefined;
  withdraw: (item: FollowUp) => void;
  renderRetarget: (item: FollowUp) => ReactNode;
  openVersion: (version: number) => void;
  onReply?: ((item: FollowUp, text: string, onSuccess: () => void) => void) | undefined;
  canReply?: boolean | ((item: FollowUp) => boolean) | undefined;
  onPostToComment?: ((item: FollowUp, threadId: string) => void) | undefined;
  postCommentPending?: boolean | undefined;
  failed: boolean;
  errorMessage?: string | undefined;
  pending: boolean;
}) {
  return (
    <>
      <p className="my-2 text-label leading-4.5 text-fg-muted">Only you can see these.</p>
      {failed && (
        <p role="status" className="text-label leading-4.5 text-fg-muted">
          {errorMessage || "Couldn't load or update follow-ups. Try again."}
        </p>
      )}
      {!items.length && !failed && (
        <p className="text-body text-fg-muted">
          {pending ? "Opening follow-ups" : "Select text or a diagram to ask a question."}
        </p>
      )}
      {items.map((item) => {
        const lost = marks && !marks.has(item.followUpId);
        const name = computers.find(({ id }) => id === item.environmentId)?.name ?? "computer";
        const focused = item.followUpId === focusedFollowUpId;
        const itemCanReply = typeof canReply === "function" ? canReply(item) : canReply;
        return (
          <FollowUpThreadCard
            key={item.followUpId}
            item={item}
            computerName={name}
            lost={Boolean(lost)}
            focused={focused}
            originAgent={originAgent}
            withdraw={withdraw}
            renderRetarget={renderRetarget}
            openVersion={openVersion}
            onReply={onReply}
            canReply={itemCanReply}
            onPostToComment={onPostToComment}
            postCommentPending={postCommentPending}
            pending={pending}
          />
        );
      })}
    </>
  );
}

function FollowUpThreadCard({
  item,
  computerName,
  lost,
  focused,
  originAgent,
  withdraw,
  renderRetarget,
  openVersion,
  onReply,
  canReply,
  onPostToComment,
  postCommentPending,
  pending,
}: {
  item: FollowUp;
  computerName: string;
  lost: boolean;
  focused: boolean;
  originAgent?: "claude-code" | "codex" | undefined;
  withdraw: (item: FollowUp) => void;
  renderRetarget: (item: FollowUp) => ReactNode;
  openVersion: (version: number) => void;
  onReply?: ((item: FollowUp, text: string, onSuccess: () => void) => void) | undefined;
  canReply?: boolean | undefined;
  onPostToComment?: ((item: FollowUp, threadId: string) => void) | undefined;
  postCommentPending?: boolean | undefined;
  pending: boolean;
}) {
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focused) return;
    cardRef.current?.scrollIntoView({ block: "nearest" });
    cardRef.current?.focus({ preventScroll: true });
  }, [focused]);
  const agentName = agentDisplayName(originAgent);
  return (
    <article
      ref={cardRef}
      tabIndex={focused ? -1 : undefined}
      data-slot="follow-up-thread"
      data-follow-up-id={item.followUpId}
      data-focused={focused ? "true" : undefined}
      className={cn(
        "mb-2 grid gap-2 rounded-card p-3 outline-none",
        focused ? "bg-fill-selected ring-1 ring-line-focus" : "bg-fill-faint",
      )}
      aria-label={`Thread on ${item.anchor.quote}`}
    >
      {item.kind === "code-check" ? (
        <div className="flex items-center gap-1.5 text-label text-fg-muted">
          <GitBranch aria-hidden="true" className="size-3.5 shrink-0" />
          <span>Code check · v{item.version}</span>
          {item.checkedAt !== undefined && (
            <span className="font-medium text-fg">
              · Checked on {explainerShortDate(item.checkedAt)}
            </span>
          )}
        </div>
      ) : (
        <blockquote className="m-0 flex items-start gap-1.5 text-label leading-4.5 wrap-anywhere text-fg-muted">
          <Quote aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
          <span>
            {lost ? (
              <>
                <s>{item.anchor.quote}</s>{" "}
                <span className="whitespace-nowrap">From v{item.version}</span>
              </>
            ) : (
              item.anchor.quote
            )}
          </span>
        </blockquote>
      )}
      {item.commentQuotes && item.commentQuotes.length > 0 && (
        <div className="grid gap-1 rounded-inner bg-surface-card p-2 text-label text-fg-muted">
          {item.commentQuotes.map((quote) => (
            <div key={quote.threadId} className="wrap-anywhere">
              <span className="font-medium text-fg">{quote.authorName}:</span>{" "}
              {quote.messages.map((message) => message.text).join(" / ")}
            </div>
          ))}
        </div>
      )}
      {item.turns?.map((turn) => (
        <div
          key={`${item.followUpId}:turn:${turn.createdAt}:${turn.question}`}
          className="grid gap-1.5"
        >
          <p className="m-0 text-body font-medium">You</p>
          <p className="m-0 text-body wrap-anywhere whitespace-pre-wrap">{turn.question}</p>
          <AgentTurnMessage
            agent={originAgent}
            agentName={agentName}
            responder={turn.responder}
            text={turn.answer}
          />
        </div>
      ))}
      <p className="m-0 text-body font-medium">You</p>
      <p className="m-0 text-body wrap-anywhere whitespace-pre-wrap">{item.question}</p>
      {item.status === "waiting" ? (
        <div className="flex flex-wrap items-center gap-1.5 text-label text-fg-muted">
          <Clock className="size-3.5" aria-hidden="true" />
          <span>
            Waiting for {computerName}
            {item.expectedResponder ? ` · ${responderLabel(item.expectedResponder)}` : ""}
          </span>
          <Button
            type="button"
            size="small"
            variant="ghost"
            onClick={() => withdraw(item)}
            disabled={pending}
          >
            Withdraw
          </Button>
          {renderRetarget(item)}
        </div>
      ) : (
        <FollowUpOutcome
          item={item}
          originAgent={originAgent}
          agentName={agentName}
          retry={renderRetarget}
          onReply={onReply}
          canReply={canReply}
          pending={pending}
        />
      )}
      {(item.publishedVersion ||
        (item.status === "answered" && item.commentQuotes && item.commentQuotes.length > 0)) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {item.publishedVersion && (
            <Button
              type="button"
              size="small"
              variant="ghost"
              onClick={() => item.publishedVersion && openVersion(item.publishedVersion)}
            >
              See it in v{item.publishedVersion}
            </Button>
          )}
          {item.status === "answered" &&
            item.commentQuotes?.map((quote) => {
              const posted = item.postedCommentThreadIds?.includes(quote.threadId) ?? false;
              return posted ? (
                <span
                  key={quote.threadId}
                  className="inline-flex items-center gap-1 text-label text-fg-muted"
                >
                  <Check aria-hidden="true" className="size-3.5" />
                  Posted to {quote.authorName}&apos;s comment
                </span>
              ) : onPostToComment ? (
                <Button
                  key={quote.threadId}
                  type="button"
                  size="small"
                  variant="secondary"
                  disabled={pending || postCommentPending}
                  onClick={() => onPostToComment(item, quote.threadId)}
                >
                  Post to {quote.authorName}&apos;s comment
                </Button>
              ) : null;
            })}
        </div>
      )}
    </article>
  );
}
