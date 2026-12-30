import {
  inboxGroupOf,
  type ControlHolder,
  type ExtendedInboxMarkAction,
  type InboxAgent,
  type InboxEntry,
  type InboxGroup,
  type QuickReplyInput,
  type QuickReplyKey,
  type StaleRequest,
} from "@sigo/terminals/contract";

import type { IconName } from "../ui/index.ts";
import { elapsedSpan, formatElapsedSpan } from "./inbox-view.ts";

export type QuickReplyMenuAction = ExtendedInboxMarkAction | "space";

export interface QuickReplyMenuItem {
  readonly key: QuickReplyMenuAction;
  readonly label: string;
  readonly icon: IconName;
}

/** What a held row offers besides an answer: none of it does harm (IOSQuickReply, IOSInbox `menu`). */
export function quickReplyMenuItems({ group, mark }: InboxEntry): QuickReplyMenuItem[] {
  return [
    ...(group === "done" && !mark.read
      ? [{ key: "read", label: "Mark as read", icon: "checkmark-circle-outline" } as const]
      : []),
    mark.pinned
      ? { key: "unpin", label: "Unpin", icon: "pin" }
      : { key: "pin", label: "Pin", icon: "pin-outline" },
    ...(group === "attention" && mark.snoozedUntil === null
      ? [{ key: "snooze", label: "Remind in 1 hour", icon: "time-outline" } as const]
      : []),
    mark.muted
      ? { key: "unmute", label: "Unmute", icon: "notifications-outline" }
      : { key: "mute", label: "Mute", icon: "notifications-off-outline" },
    { key: "space", label: "Show its Space", icon: "browsers-outline" },
  ];
}

// Copy for Stale request (IOSStateStale).

/** A key somebody pressed, as the terminal got it. */
function keyLabel(key: QuickReplyKey): string {
  if (key === "enter") return "Enter";
  if (key === "esc") return "Esc";
  return `Press ${key}`;
}

/** Relative past time: "6 min ago", or "just now" when under 1 minute. */
export function ago(at: number, now: number): string {
  const span = elapsedSpan(at, now);
  if (!span) return "";
  if (span.kind === "just-now") return "just now";
  return `${formatElapsedSpan(span)} ago`;
}

/** Handler display name: computer name for local owner, or fallback "Another device". */
export function handlerName(holder: ControlHolder, computerName: string): string {
  return holder.kind === "computer" ? computerName : holder.name || "Another device";
}

/** Replied input description on the stale-request screen. */
export function describeInput(input: QuickReplyInput | null): string {
  if (!input) return "Typed in terminal";
  return input.kind === "key" ? keyLabel(input.key) : input.text;
}

const STATE_TEXT: Record<NonNullable<InboxAgent["state"]>, string> = {
  idle: "idle",
  in_progress: "in progress",
  done: "done",
  needs_you: "needs you",
  error: "in error",
};

/** Current agent status line at the bottom of the stale-request card. */
export function agentNow(agent: InboxAgent | null): { text: string; group: InboxGroup | null } {
  if (!agent) return { text: "Terminal has ended", group: null };
  if (!agent.state) return { text: "Agent has not reported a state", group: "idle" };
  return {
    text:
      agent.state === "needs_you"
        ? "Agent needs you now"
        : `Agent is ${STATE_TEXT[agent.state]} now`,
    group: inboxGroupOf(agent.state),
  };
}

/** Stale-request title and explanation; `where` is the handler display name when known. */
export function staleCopy(
  stale: StaleRequest,
  where: string | null,
): { title: string; body: string; canOpen: boolean } {
  switch (stale.status) {
    case "handled":
      return {
        title: "Stale request",
        body: where
          ? `Someone replied on ${where} after this notification was sent. To avoid running it twice, replies are no longer offered here.`
          : "This request was already handled elsewhere. To avoid running it twice, replies are no longer offered here.",
        canOpen: true,
      };
    case "superseded":
      return {
        title: "Stale request",
        body: "The agent moved on to a newer request. To avoid sending the wrong reply, open the terminal to see the latest frame.",
        canOpen: true,
      };
    case "unverifiable":
      return {
        title: "Unable to verify request",
        body: "The computer could not confirm whether this request is still waiting. To avoid running it twice, open the terminal to check.",
        canOpen: true,
      };
    case "terminal_unavailable":
      return {
        title: "Terminal has ended",
        body: "The original terminal has ended or is no longer available, so replies are no longer offered here.",
        canOpen: false,
      };
  }
}
