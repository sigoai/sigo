import type { FollowUp, FollowUpResponder } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";
import { ArrowUp, Clock, Quote } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { AgentMark, Button, cn } from "../../ui/index.ts";
import { terminalLink } from "../terminals/terminal-links.ts";
import type { FollowUpComputer } from "./use-explainer-follow-ups.ts";

export function responderLabel(responder: FollowUpResponder | undefined): string {
  return responder === "original-conversation" ? "Original conversation" : "New agent";
}

export function agentDisplayName(agent: "claude-code" | "codex" | undefined): string {
  if (agent === "claude-code") return "Claude";
  if (agent === "codex") return "Codex";
  return "Agent";
}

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
  failed: boolean;
  errorMessage?: string | undefined;
  pending: boolean;
}) {
  return (
    <>
      <p className="my-2 text-body-sm text-fg-muted">Only you can see these.</p>
      {failed && (
        <p role="status" className="text-body-sm text-fg-muted">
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
      <blockquote className="m-0 flex items-start gap-1.5 text-body-sm wrap-anywhere text-fg-muted">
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
        <div className="flex flex-wrap items-center gap-1.5 text-body-sm text-fg-muted">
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
      {item.publishedVersion && (
        <Button
          type="button"
          size="small"
          variant="ghost"
          className="justify-self-start"
          onClick={() => item.publishedVersion && openVersion(item.publishedVersion)}
        >
          See it in v{item.publishedVersion}
        </Button>
      )}
    </article>
  );
}

function AgentTurnMessage({
  agent,
  agentName,
  responder,
  text,
}: {
  agent?: "claude-code" | "codex" | undefined;
  agentName: string;
  responder: FollowUpResponder | undefined;
  text: string;
}) {
  return (
    <div className="grid gap-1 text-body">
      <div className="flex items-center gap-1.5 text-body-sm">
        <AgentMark agent={agent ?? null} fallback="shell" aria-hidden="true" />
        <span className="font-semibold text-fg">{agentName}</span>
        <span data-slot="follow-up-responder" className="text-fg-muted">
          {responderLabel(responder)}
        </span>
      </div>
      <p className="m-0 wrap-anywhere whitespace-pre-wrap">{text}</p>
    </div>
  );
}

function FollowUpReplyBox({
  item,
  onReply,
  disabled,
  placeholder = "Reply…",
}: {
  item: FollowUp;
  onReply: (item: FollowUp, text: string, onSuccess: () => void) => void;
  disabled: boolean;
  placeholder?: string;
}) {
  const [reply, setReply] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = reply.trim();
    if (!text || disabled || !event.nativeEvent.isTrusted) return;
    onReply(item, text, () => setReply(""));
  }
  return (
    <form onSubmit={submit} className="flex items-center gap-1.5">
      <input
        type="text"
        value={reply}
        onChange={(event) => setReply(event.currentTarget.value)}
        placeholder={placeholder}
        aria-label="Reply to follow-up"
        maxLength={4000}
        disabled={disabled}
        className="h-8.5 min-w-0 flex-1 rounded-capsule border-0 bg-surface-card px-3 text-body text-fg ring-1 ring-line-input outline-none placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus"
      />
      <Button
        type="submit"
        size="small"
        variant="accent"
        iconOnly
        aria-label="Send reply"
        disabled={disabled || !reply.trim()}
      >
        <ArrowUp aria-hidden="true" />
      </Button>
    </form>
  );
}

function FollowUpOutcome({
  item,
  originAgent,
  agentName,
  retry,
  onReply,
  canReply,
  pending,
}: {
  item: FollowUp;
  originAgent?: "claude-code" | "codex" | undefined;
  agentName: string;
  retry: (item: FollowUp) => ReactNode;
  onReply?: ((item: FollowUp, text: string, onSuccess: () => void) => void) | undefined;
  canReply?: boolean | undefined;
  pending: boolean;
}) {
  if (item.status === "answered") {
    return (
      <div className="grid gap-2">
        <AgentTurnMessage
          agent={originAgent}
          agentName={agentName}
          responder={item.responder}
          text={item.answer ?? ""}
        />
        {onReply && (
          <FollowUpReplyBox item={item} onReply={onReply} disabled={pending || !canReply} />
        )}
      </div>
    );
  }
  if (item.status === "needs-you") {
    return (
      <div className="grid gap-2">
        <AgentTurnMessage
          agent={originAgent}
          agentName={agentName}
          responder={item.responder}
          text={item.answer ?? ""}
        />
        <div className="flex items-center gap-1.5 text-body-sm font-medium text-status-attention">
          <span aria-hidden="true" className="size-1.5 rounded-capsule bg-status-attention" />
          Needs you
        </div>
        {item.choices && item.choices.length > 0 && onReply && (
          <div className="flex flex-wrap gap-1.5">
            {item.choices.map((choice) => (
              <Button
                key={choice}
                type="button"
                size="small"
                variant="secondary"
                disabled={pending || !canReply}
                onClick={() => onReply(item, choice, () => undefined)}
              >
                {choice}
              </Button>
            ))}
          </div>
        )}
        {onReply && (
          <FollowUpReplyBox item={item} onReply={onReply} disabled={pending || !canReply} />
        )}
      </div>
    );
  }
  if (item.status === "active") {
    return (
      <div className="flex flex-wrap items-center gap-2 text-body-sm text-fg-muted">
        <span>In progress</span>
        <span data-slot="follow-up-responder">{responderLabel(item.responder)}</span>
        {item.terminal && (
          <Link {...terminalLink({ environmentId: item.environmentId, ...item.terminal })}>
            Open
          </Link>
        )}
      </div>
    );
  }
  if (item.status === "failed") {
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-body-sm text-fg-muted">
        {item.failure === "repository-unavailable"
          ? "The repository is unavailable on this computer."
          : item.failure === "agent-exited"
            ? `${agentName} stopped before answering.`
            : "The computer couldn't deliver this follow-up."}
        {retry(item)}
      </div>
    );
  }
  return <span className="text-body-sm text-fg-muted">Withdrawn</span>;
}
