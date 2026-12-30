// The newest sentence of an agent, for its row on the first page (rule T3): the question while it waits, what it does
// while it works, and what it said last after that.
import { loanLabel } from "@sigo/commands/lending";
import type { ChatState } from "@sigo/conversations/client";
import type { InboxEntry } from "@sigo/terminals/contract";

import { askSummary } from "./inbox-view.ts";

/** The first line of Markdown that says something, without its signs. */
export function plainLine(markdown: string): string {
  const lines = markdown
    .replace(/```[\s\S]*?(?:```|$)/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`/g, "")
    .split("\n")
    .map((line) => line.replace(/^\s*(?:(?:#{1,6}|>|[-*+]|\d+\.)\s+)+/, "").trim());
  return lines.find((line) => /[\p{L}\p{N}]/u.test(line)) ?? "";
}

/** What the chat of a terminal shows last; empty when that is not from the agent. */
export function chatLine(state: Pick<ChatState, "status" | "rows"> | undefined): string {
  const phase = state?.status.phase;
  if (phase?.case === "working" && phase.value.line) return phase.value.line;
  const kind = state?.rows.at(-1)?.kind;
  switch (kind?.case) {
    case "reply":
      return plainLine(kind.value.text);
    case "steps": {
      const { step, line } = kind.value;
      return step ? [step.verb, step.subject].filter(Boolean).join(" ") : line;
    }
    case "agent":
      return kind.value.line;
    case "notice":
      return plainLine(kind.value.text);
    default:
      return "";
  }
}

export function newestSentence(
  entry: InboxEntry,
  chat: Pick<ChatState, "status" | "rows"> | undefined,
): string {
  if (entry.loan) return loanLabel(entry.loan);
  if (entry.group === "attention") return (askSummary(entry) ?? "").replace(/\s+/g, " ").trim();
  return chatLine(chat) || plainLine(entry.message ?? "");
}
