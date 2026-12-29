import type { RoutineHit } from "@sigo/routines/contract";

import { cn, StatusDot } from "../../ui/index.ts";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
} from "../bots/bot-settings-section.tsx";

export function clockTime(ms: number) {
  const date = new Date(ms);
  return date.getHours() + ":" + String(date.getMinutes()).padStart(2, "0");
}

export function dayLabel(ms: number, now: number) {
  const date = new Date(ms);
  const today = new Date(now);
  if (today.toDateString() === date.toDateString()) return "Today";
  today.setDate(today.getDate() - 1);
  if (today.toDateString() === date.toDateString()) return "Yesterday";
  today.setDate(today.getDate() + 2);
  if (today.toDateString() === date.toDateString()) return "Tomorrow";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function description(
  state: RoutineHit["state"],
  bot: string,
  computer: string,
  question: string | undefined,
): { text: string; why?: string } {
  switch (state.kind) {
    case "working":
      return { text: bot + " is working on it" };
    case "reported":
      return { text: state.report };
    case "failed":
      return { text: state.reason, why: state.nextStep };
    case "nothingToReport":
      return { text: "Nothing to report" };
    case "superseded":
      return { text: "A newer one took its place" };
    case "waiting":
      switch (state.reason) {
        case "decision":
          return { text: question ?? bot + " needs your answer" };
        case "model":
          return {
            text: "Waits for a model",
            why: "This starts by itself as soon as the model works.",
          };
        case "capacity":
          return {
            text: "Waits for its turn",
            why:
              bot +
              " is busy in other conversations. This starts by itself when one of them is done.",
          };
        case "paused":
          return { text: "Waits for " + bot, why: "Resume " + bot + " and this starts by itself." };
        case "quota":
          return {
            text: "Waits for more time",
            why: "This starts by itself when the allowance resets.",
          };
        case "offline":
          return {
            text: "Waits for " + computer,
            why: "The computer is offline. Wake it or turn it on, and this starts by itself, once.",
          };
      }
  }
}

export function RoutineHistoryRow({
  hit,
  bot,
  computer,
  now,
  latest,
  selected,
  question,
  onOpen,
  onRetry,
  onModels,
}: {
  readonly hit: RoutineHit;
  readonly bot: string;
  readonly computer: string;
  readonly now: number;
  readonly latest: boolean;
  readonly selected: boolean;
  readonly question: string | undefined;
  readonly onOpen: () => void;
  readonly onRetry: (() => void) | undefined;
  readonly onModels: (() => void) | undefined;
}) {
  const { state, createdAt, scheduledFor } = hit;
  const { text, why } = description(state, bot, computer, question);
  const needs = state.kind === "waiting" && state.reason === "decision";
  const waiting = state.kind === "waiting" && !needs;
  const failed = state.kind === "failed";
  const time = waiting ? scheduledFor : createdAt;
  const day = dayLabel(time, now);
  const late = !waiting && createdAt - scheduledFor >= 60000;
  const model = state.kind === "waiting" && state.reason === "model";
  return (
    <div className="wrap-anywhere">
      <button
        type="button"
        disabled={waiting || !hit.conversationId}
        aria-current={selected || undefined}
        onClick={onOpen}
        className={cn(
          BOT_SETTINGS_ROW_BUTTON_CLASS,
          "min-h-13 py-1.5 disabled:text-fg",
          selected && "bg-fill-selected",
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              !failed && "truncate",
              (state.kind === "nothingToReport" || state.kind === "superseded") && "text-fg-muted",
              latest && !selected && state.kind === "reported" && "font-semibold",
            )}
          >
            {text}
          </span>
          <span className="text-label text-fg-muted">
            {failed && (
              <>
                <span className="text-danger">Failed</span> &middot;{" "}
              </>
            )}
            {needs && (
              <>
                <span className="text-fg">Needs you</span> &middot;{" "}
              </>
            )}
            {waiting ? "Since " + (day === "Today" ? "today" : day) : day}, {clockTime(time)}
            {late && " instead of " + clockTime(scheduledFor)}
          </span>
        </span>
        {state.kind === "working" && <StatusDot status="active" spin />}
        {needs && <StatusDot status="attention" />}
      </button>
      {latest && why && (
        <div className="px-2 pb-2.5 text-fg-muted">
          {why}
          {model && onModels && (
            <div className="pt-2">
              <button type="button" className={BOT_SETTINGS_PILL_ACTION_CLASS} onClick={onModels}>
                Open Models
              </button>
            </div>
          )}
          {failed && onRetry && (
            <div className="pt-2">
              <button type="button" className={BOT_SETTINGS_PILL_ACTION_CLASS} onClick={onRetry}>
                Try again
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
