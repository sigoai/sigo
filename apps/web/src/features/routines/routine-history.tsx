import type { RoutineHit } from "@sigo/routines/contract";
import { clockTime, dayLabel, describeRoutineHit } from "@sigo/routines/headless";

import { cn, StatusDot } from "../../ui/index.ts";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
} from "../bots/bot-settings-section.tsx";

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
  const { text, why } = describeRoutineHit(state, bot, computer, question);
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
