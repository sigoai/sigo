import type { ExplainerFollowUpInboxItem } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";

import { AgentMark, UnreadTitle } from "../../ui/index.ts";
import { explainerLink } from "./explainer-links.ts";

export const EMPTY_EXPLAINER_FOLLOW_UP_INBOX: readonly ExplainerFollowUpInboxItem[] = [];

function agentLabel(agent: ExplainerFollowUpInboxItem["agent"]): string {
  if (agent === "claude-code") return "Claude";
  if (agent === "codex") return "Codex";
  return "Agent";
}

function elapsed(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

export function InboxExplainerFollowUpNeedsYouRows({
  items,
  now,
}: {
  items: readonly ExplainerFollowUpInboxItem[];
  now: number;
}) {
  return items.map((item) => (
    <Link
      key={`explainer-follow-up:${item.followUpId}`}
      {...explainerLink(item.explainerId, item.followUpId)}
      data-slot="inbox-explainer-follow-up"
      data-follow-up-status="needs-you"
      data-follow-up-id={item.followUpId}
      className="flex min-w-0 items-start gap-2 rounded-row px-2 py-1.5 text-body text-fg no-underline hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
    >
      <AgentMark
        agent={item.agent ?? null}
        fallback="shell"
        className="mt-0.5"
        aria-hidden="true"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <UnreadTitle unread className="min-w-0 flex-1 truncate">
            {item.explainerTitle}
          </UnreadTitle>
          <span className="flex-none text-label text-fg-subtle">
            {elapsed(item.updatedAt, now)}
          </span>
        </span>
        <span className="line-clamp-2 text-label leading-4.5 text-fg-muted">{item.preview}</span>
      </span>
    </Link>
  ));
}

export function InboxExplainerFollowUpDoneRows({
  items,
  now,
}: {
  items: readonly ExplainerFollowUpInboxItem[];
  now: number;
}) {
  return items.map((item) => {
    const unread = item.readAt == null;
    return (
      <Link
        key={`explainer-follow-up:${item.followUpId}`}
        {...explainerLink(item.explainerId, item.followUpId)}
        data-slot="inbox-explainer-follow-up"
        data-follow-up-status="answered"
        data-follow-up-id={item.followUpId}
        className="flex min-w-0 items-start gap-2 rounded-row px-2 py-1.5 text-body text-fg no-underline hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <AgentMark
          agent={item.agent ?? null}
          fallback="shell"
          className="mt-0.5"
          aria-hidden="true"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline gap-2">
            <UnreadTitle unread={unread} className="min-w-0 flex-1 truncate">
              {item.explainerTitle}
            </UnreadTitle>
            <span className="flex-none text-label text-fg-subtle">
              {elapsed(item.updatedAt, now)}
            </span>
          </span>
          <span className="truncate text-label text-fg-muted">
            {`${agentLabel(item.agent)} answered your follow-up`}
          </span>
        </span>
      </Link>
    );
  });
}
