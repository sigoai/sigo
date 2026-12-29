import type { BotDecisionCardView } from "@sigo/bots/contract";
import type { RoutineSummary, RoutineHit } from "@sigo/routines/contract";
import type { BotRoutines } from "@sigo/routines/headless";
import { useState } from "react";

import { Switch, cn, Skeleton } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_PILL_ACTION_CLASS as pill,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
} from "../bots/bot-settings-section.tsx";
import { RoutineHistoryRow, dayLabel, clockTime } from "./routine-history.tsx";
import { formatRoutineTrigger, localOffsetMinutes } from "./routine-schedule.ts";
import { useRoutineHistory } from "./routines-api.ts";

export interface OpenRoutine {
  readonly hit: RoutineHit;
  readonly name: string;
}
export interface RoutineContext {
  readonly computer?: string;
  readonly online?: boolean;
  readonly blocked?: "model" | "paused" | "quota" | undefined;
  readonly onModels?: () => void;
  readonly cards?: readonly BotDecisionCardView[];
  readonly openId?: string | undefined;
  readonly onConversation?: (selection: OpenRoutine) => void;
}

function startBlock(bot: string, blocked: RoutineContext["blocked"], hits: readonly RoutineHit[]) {
  if (blocked === "paused") return "Resume " + bot + " first.";
  if (blocked === "quota") return "Wait for the allowance to reset.";
  if (blocked === "model") return bot + " needs a model first.";
  for (const { state } of hits) {
    if (state.kind === "working") return bot + " is on it now.";
    if (state.kind === "waiting") {
      switch (state.reason) {
        case "model":
          return bot + " needs a model first.";
        case "capacity":
          return "It starts by itself in a moment.";
        case "decision":
          return "Answer " + bot + " first.";
        case "offline":
          return "Computer offline";
        case "paused":
          return "Resume " + bot + " first.";
        case "quota":
          return "Wait for the allowance to reset.";
      }
    }
  }
  return null;
}

const heading = cn(BOT_SETTINGS_FIELD_LABEL_CLASS, "mt-0 mb-1");
export function RoutineDetail({
  routine: listed,
  environmentId,
  botName,
  online = true,
  computer = "this computer",
  blocked,
  openId,
  onConversation,
  cards,
  onModels,
  toggle,
  runNow,
  onEdit,
}: RoutineContext & {
  readonly environmentId: string;
  readonly botName: string;
  readonly routine: RoutineSummary;
  readonly onEdit: (routine: RoutineSummary) => void;
} & Pick<BotRoutines, "toggle" | "runNow">) {
  const now = useNow();
  const [expanded, setExpanded] = useState(false);
  const history = useRoutineHistory(environmentId, listed.botId, listed.id, online);
  const detail = history.data;
  const routine = detail && detail.routine.version >= listed.version ? detail.routine : listed;
  const hits = detail?.hits.toSorted((a, b) => b.createdAt - a.createdAt) ?? [];
  const trigger = routine.trigger;
  const webhook = trigger?.kind === "webhook";
  const call = detail?.replayableWebhookAt;
  const next =
    trigger?.kind === "schedule" && routine.enabled && routine.nextRunAt !== null
      ? routine.nextRunAt
      : null;
  const overdue = !online && next !== null && next <= now;
  const schedule = trigger ? formatRoutineTrigger(trigger, localOffsetMinutes()) : null;
  const long = routine.instructions.length > 280 || routine.instructions.split("\n").length > 6;
  const reason = !online
    ? "Computer offline"
    : history.isError
      ? "Check what happened before starting again."
      : !detail
        ? "Checking what happened..."
        : !trigger
          ? "Choose what to watch first."
          : webhook && call === undefined
            ? "It uses the last call, and there has not been one yet. Send one from the other service first."
            : startBlock(botName, blocked, hits);
  const disabled = !!reason || runNow.isPending || toggle.isPending;
  const start = () => {
    if (!disabled)
      runNow.mutate(routine.id, {
        onSuccess: (result) => history.refresh(result.hit),
        onError: () => history.refresh(),
      });
  };
  const unconfirmed =
    runNow.variables === routine.id &&
    (runNow.isError || (runNow.data && !runNow.data.executed && !runNow.data.queued));
  return (
    <div className="flex min-w-0 flex-col gap-5 px-2 text-body text-fg">
      <div>
        <div className="flex items-start gap-3">
          <h3 className="m-0 min-w-0 flex-1 text-title font-semibold wrap-anywhere">
            {routine.name}
          </h3>
          <Switch
            size="md"
            aria-label={routine.name}
            disabled={
              !online || toggle.isPending || !trigger || (!routine.enabled && !routine.canEnable)
            }
            checked={routine.enabled}
            onCheckedChange={(enabled) =>
              toggle.mutate(
                { routineId: routine.id, expectedVersion: routine.version, enabled },
                { onSuccess: () => history.refresh() },
              )
            }
          />
        </div>
        {trigger && (
          <p className="mt-1 mb-0 text-pretty wrap-anywhere text-fg-muted">
            {webhook
              ? trigger.hasHmacSecret
                ? "When another service calls it, with a signature"
                : "When another service calls it, without a signature. " +
                  botName +
                  " only proposes a Task then, and you start it."
              : schedule}
            {next !== null &&
              next > now &&
              ". Next: " + dayLabel(next, now).toLowerCase() + " at " + clockTime(next)}
          </p>
        )}
        {routine.disabledReason && (
          <div className="mt-2" role="status">
            {routine.disabledReason}
            {online && !routine.canEnable && (
              <div className="pt-2">
                <button className={pill} type="button" onClick={() => onEdit(routine)}>
                  {trigger?.kind === "schedule"
                    ? "Change the time\u2026"
                    : "Change the trigger\u2026"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <section>
        <h4 className={heading}>Instructions</h4>
        <p
          className={cn(
            "m-0 text-pretty wrap-anywhere whitespace-pre-wrap",
            long && !expanded && "line-clamp-6",
          )}
        >
          {routine.instructions}
        </p>
        {long && (
          <button
            type="button"
            className={BOT_SETTINGS_TEXT_ACTION_CLASS}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show less" : "Show all"}
          </button>
        )}
      </section>
      <div>
        <div className="flex gap-2">
          <button className={pill} type="button" onClick={start} disabled={disabled}>
            Start now
          </button>
          <button className={pill} type="button" disabled={!online} onClick={() => onEdit(routine)}>
            Edit&hellip;
          </button>
        </div>
        {(reason || webhook || unconfirmed) && (
          <p role="status" className="mt-1.5 mb-0 text-label text-fg-muted">
            {reason ??
              (unconfirmed
                ? "Could not confirm the start. Check what happened before trying again."
                : call !== undefined
                  ? "Uses the last call, from " +
                    dayLabel(call, now).toLowerCase() +
                    ", " +
                    clockTime(call) +
                    "."
                  : null)}
          </p>
        )}
        {blocked === "model" &&
          onModels &&
          !hits.some((h) => h.state.kind === "waiting" && h.state.reason === "model") && (
            <button type="button" className={pill} onClick={onModels}>
              Open Models
            </button>
          )}
      </div>
      <section aria-label="What happened" aria-busy={online && history.isPending}>
        <h4 className={heading}>What happened</h4>
        {online && history.isPending && <Skeleton className="h-3 w-4/5" />}
        {online && history.isError && (
          <div role="alert">
            Could not read what happened.{" "}
            <button className={pill} type="button" onClick={() => history.refresh()}>
              Try again
            </button>
          </div>
        )}
        {overdue && (
          <div>
            Waits for {computer}
            <p className="m-0 text-label text-fg-muted">
              Since {dayLabel(next, now)}, {clockTime(next)}
            </p>
            Wake it or turn it on, and this starts by itself, once.
          </div>
        )}
        {online && detail && !hits.length && (
          <p className="m-0 text-fg-subtle">
            Nothing yet.{webhook && " It starts with the first call."}
          </p>
        )}
        <div className="-mx-2 divide-y divide-line-hair">
          {hits.map((hit, i) => (
            <RoutineHistoryRow
              key={hit.id}
              hit={hit}
              now={now}
              latest={i === 0}
              selected={openId === hit.conversationId}
              question={
                cards?.find(
                  (card) => card.conversationId === hit.conversationId && card.status === "pending",
                )?.payload.title
              }
              bot={botName}
              computer={computer}
              onOpen={() => onConversation?.({ hit, name: routine.name })}
              onRetry={disabled ? undefined : start}
              onModels={onModels}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
