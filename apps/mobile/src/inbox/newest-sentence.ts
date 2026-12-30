// The newest sentence of an agent, for its row on the first page (rule T3): the question while it waits, and
// otherwise what it said last, `Thinking` while it works and has said nothing yet, or `Ready`.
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

/** What the agent said last since the person wrote. Its tool calls are left out. */
export function lastWords(rows: ChatState["rows"] = []): string {
  for (const { kind } of rows.toReversed()) {
    if (kind.case === "you") return "";
    const words = kind.case === "reply" || kind.case === "notice" ? plainLine(kind.value.text) : "";
    if (words) return words;
  }
  return "";
}

export function newestSentence(
  entry: InboxEntry,
  chat: Pick<ChatState, "rows"> | undefined,
): string {
  if (entry.loan) return loanLabel(entry.loan);
  if (entry.group === "attention") return (askSummary(entry) ?? "").replace(/\s+/g, " ").trim();
  const words = lastWords(chat?.rows);
  if (entry.group === "active") return words || "Thinking";
  return words || plainLine(entry.message ?? "") || (chat ? "Ready" : "");
}
