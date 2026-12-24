import type { FollowUp, FollowUpResponder } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";
import { ArrowUp } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { AgentMark, Button } from "../../ui/index.ts";
import { terminalRouteLink } from "../environment/computer-links.ts";
import { webWorkbenchClosed } from "../web-workbench-closed/web-workbench-closed.ts";

export function responderLabel(responder: FollowUpResponder | undefined): string {
  return responder === "original-conversation" ? "Original conversation" : "New agent";
}

export function agentDisplayName(agent: "claude-code" | "codex" | undefined): string {
  if (agent === "claude-code") return "Claude";
  if (agent === "codex") return "Codex";
  return "Agent";
}

export function AgentTurnMessage({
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
        variant="primary"
        iconOnly
        aria-label="Send reply"
        disabled={disabled || !reply.trim()}
      >
        <ArrowUp aria-hidden="true" />
      </Button>
    </form>
  );
}

export function FollowUpOutcome({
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
        {item.terminal && !webWorkbenchClosed() && (
          <Link
            {...terminalRouteLink({
              environmentId: item.environmentId,
              coreId: item.terminal.coreId,
              terminalId: item.terminal.address,
            })}
          >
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
