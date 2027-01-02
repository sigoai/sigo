// The line about what a Bot does now (decision 0272).
import type { BotReplyPart } from "./bot-summary-schemas.ts";

export interface BotNow {
  readonly words: string;
  readonly since: number | undefined;
}

/** What the line about now says. Nothing while an answer is written, because its text stands there. */
export function botNow(parts: readonly BotReplyPart[]): BotNow | undefined {
  const status = parts.find((part) => part.kind === "status");
  if (!status || status.status === "writing") return;
  return { words: status.step ?? "Thinking", since: status.since };
}

/** The time beside the line about now, such as `8s` or `1m 20s`. None before the fifth second. */
export function botStepTime(ms: number): string | undefined {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 5) return;
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds}s`;
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
