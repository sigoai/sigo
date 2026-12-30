import type { BotDecisionCardView } from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import type { RoutineHit, GetRoutineResponse } from "@sigo/routines/contract";
import {
  clockTime,
  describeRoutineHit,
  formatRoutineTrigger,
  localOffsetMinutes,
  routineStartBlock,
  useBotRoutines,
  useRoutineHistory,
} from "@sigo/routines/headless";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button, SettingsGroup, Skeleton, SkeletonList, StateMark } from "../ui/index.ts";
import { useAfter } from "../ui/patterns/chat-thread/useAfter.ts";
import { HomeProblem, HomeText } from "./bot-home-parts.tsx";
import { RoutineSwitch, routineLabel, routineTime } from "./bot-routine-list.tsx";

const BONES = [
  { text: "w-[82%]", when: "w-[40%]" },
  { text: "w-[44%]", when: "w-[30%]" },
  { text: "w-[70%]", when: "w-[36%]" },
] as const;

interface HistoryProps {
  readonly bot: { name: string };
  readonly computer: string;
  readonly now: number;
  readonly cards: readonly BotDecisionCardView[];
  readonly onOpen: (hit: RoutineHit) => void;
  readonly onModel: () => void;
}
function RoutineHistory({
  hits,
  bot,
  computer,
  now,
  cards,
  onOpen,
  onModel,
  onRetry,
  loading,
}: HistoryProps & {
  readonly loading: boolean;
  readonly hits: readonly RoutineHit[];
  readonly onRetry: (() => void) | undefined;
}) {
  return (
    <SettingsGroup caption="What happened">
      {loading && (
        <SkeletonList
          count={BONES.length}
          accessibilityLabel="Loading what happened"
          renderItem={({ index }) => (
            <View className="h-[66px] justify-center gap-[10px] px-[18px]">
              <Skeleton className={`h-[12px] rounded-full ${BONES[index]?.text}`} />
              <Skeleton className={`h-[10px] rounded-full ${BONES[index]?.when}`} />
            </View>
          )}
        />
      )}
      {!loading && !hits.length && (
        <Text className="p-4 text-body text-fg-muted">Nothing yet.</Text>
      )}
      {hits.map((hit, i) => {
        const { state, createdAt, scheduledFor } = hit;
        const needs = state.kind === "waiting" && state.reason === "decision";
        const waiting = state.kind === "waiting" && !needs;
        const failed = state.kind === "failed";
        const question = cards.find(
          (c) => c.conversationId === hit.conversationId && c.status === "pending",
        )?.payload.title;
        const { text, why } = describeRoutineHit(state, bot.name, computer, question);
        const quiet = state.kind === "nothingToReport" || state.kind === "superseded";
        return (
          <View key={hit.id} className={i ? "mx-4 border-t border-line-hair py-3" : "mx-4 py-3"}>
            <Pressable
              className="min-h-12 flex-row items-center gap-3"
              testID={"routine-hit-" + hit.id}
              accessibilityRole="button"
              disabled={waiting || !hit.conversationId}
              onPress={() => onOpen(hit)}
            >
              <View className="flex-1">
                <Text
                  numberOfLines={failed ? undefined : 1}
                  className={
                    quiet
                      ? "text-body text-fg-muted"
                      : !i && state.kind === "reported"
                        ? "text-body font-semibold text-fg"
                        : "text-body text-fg"
                  }
                >
                  {text}
                </Text>
                <Text className="text-label text-fg-muted">
                  {failed ? (
                    <Text className="text-danger">Failed{" \u00b7 "}</Text>
                  ) : needs ? (
                    "Needs you \u00b7 "
                  ) : waiting ? (
                    "Since "
                  ) : (
                    ""
                  )}
                  {routineTime(waiting ? scheduledFor : createdAt, now)}
                  {!waiting && createdAt - scheduledFor >= 60000
                    ? " instead of " + clockTime(scheduledFor)
                    : ""}
                </Text>
              </View>
              {(needs || state.kind === "working") && (
                <StateMark state={needs ? "needs" : "working"} />
              )}
            </Pressable>
            {!i && why && <Text className="mt-1 text-label text-fg-muted">{why}</Text>}
            {!i && waiting && state.reason === "model" && (
              <Button variant="secondary" onPress={onModel}>
                Open Models
              </Button>
            )}
            {!i && failed && onRetry && (
              <Button variant="secondary" onPress={onRetry}>
                Try again
              </Button>
            )}
          </View>
        );
      })}
    </SettingsGroup>
  );
}

export function BotRoutineDetail(
  props: HistoryProps & {
    readonly target: BotActionTarget;
    readonly bot: { name: string; id: string };
    readonly routineId: string;
    readonly online: boolean;
    readonly blocked?: "model" | "paused" | "quota" | undefined;
    readonly onWrite: () => void;
  },
) {
  const { bot, target, routineId, online, computer } = props;
  const history = useRoutineHistory(target, bot.id, routineId, online);
  const {
    data: list,
    toggle,
    runNow,
  } = useBotRoutines(target.environmentKey, target.rpc, bot.id, online);
  const slow = useAfter(10000, online && history.isPending ? routineId : undefined);
  const known = list?.routines.find(({ id }) => id === routineId);
  const loading = !history.data && online && history.isPending && !slow;
  const detail = history.data ?? (loading && known ? { routine: known, hits: [] } : undefined);
  if (!detail)
    return (
      <View className="gap-4 p-5">
        {!online ? (
          <HomeText>Computer offline</HomeText>
        ) : history.isError || slow ? (
          <>
            <HomeProblem>
              {"Still waiting for " + computer + ". Check that it is awake and online."}
            </HomeProblem>
            <Button onPress={() => history.refresh()}>Try again</Button>
          </>
        ) : (
          <SkeletonList
            count={3}
            accessibilityLabel="Loading what happened"
            itemClassName="h-[72px] w-full rounded-grouped"
            className="gap-5"
          />
        )}
      </View>
    );
  return (
    <RoutineDetails
      {...props}
      detail={detail}
      loading={loading}
      changing={toggle.isPending}
      starting={runNow.isPending}
      toggleError={toggle.isError}
      historyError={history.isError}
      unconfirmed={
        runNow.isError || !!(runNow.data && !runNow.data.executed && !runNow.data.queued)
      }
      onRefresh={() => history.refresh()}
      onToggle={(enabled) =>
        toggle.mutate(
          { routineId, expectedVersion: detail.routine.version, enabled },
          { onSettled: () => history.refresh() },
        )
      }
      onStart={() =>
        runNow.mutate(routineId, {
          onSuccess: (res) => history.refresh(res.hit),
          onError: () => history.refresh(),
        })
      }
    />
  );
}

export function RoutineDetails(
  props: HistoryProps & {
    readonly detail: GetRoutineResponse;
    readonly online: boolean;
    readonly blocked?: "model" | "paused" | "quota" | undefined;
    /** Only the Routine itself is known so far. */
    readonly loading?: boolean;
    readonly changing?: boolean;
    readonly starting?: boolean;
    readonly toggleError?: boolean;
    readonly historyError?: boolean;
    readonly unconfirmed?: boolean;
    readonly onWrite: () => void;
    readonly onStart: () => void;
    readonly onRefresh: () => void;
    readonly onToggle: (enabled: boolean) => void;
  },
) {
  const {
    detail,
    bot,
    computer,
    now,
    online,
    blocked,
    loading = false,
    changing = false,
    starting = false,
    historyError,
    toggleError,
    unconfirmed,
  } = props;
  const insets = useSafeAreaInsets();
  const { routine, replayableWebhookAt: call } = detail;
  const hits = [...detail.hits].sort((a, b) => b.createdAt - a.createdAt);
  const { trigger, nextRunAt } = routine;
  const webhook = trigger?.kind === "webhook";
  const reason = loading
    ? undefined
    : !online
      ? "Computer offline"
      : historyError
        ? "Check what happened before starting again."
        : !trigger
          ? "It needs something to watch first."
          : webhook && call === undefined
            ? "It uses the last call, and there has not been one yet. Send one from the other service first."
            : routineStartBlock(bot.name, blocked, hits);
  const disabled = loading || !!reason || changing || starting;
  function start() {
    if (!disabled) props.onStart();
  }
  const label = webhook
    ? "When another service calls it" +
      (trigger.hasHmacSecret
        ? ", with a signature"
        : ", without a signature. " + bot.name + " only proposes a Task then, and you start it.")
    : trigger
      ? formatRoutineTrigger(trigger, localOffsetMinutes())
      : "Nothing to watch";
  return (
    <View className="flex-1 bg-surface-grouped">
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 p-4">
        {routine.name.length > 32 && (
          <Text className="px-4 text-body font-semibold text-fg">{routine.name}</Text>
        )}
        <SettingsGroup>
          <View className="flex-row items-center gap-3 p-4">
            <View className="flex-1">
              <Text className="text-body text-fg">{label}</Text>
              {(!routine.enabled || nextRunAt !== null) && (
                <Text className="text-body text-fg">{routineLabel(routine, now)}</Text>
              )}
            </View>
            <RoutineSwitch
              routine={routine}
              online={online && !starting && !changing}
              onToggle={props.onToggle}
            />
          </View>
        </SettingsGroup>
        {toggleError && (
          <HomeProblem>
            Could not change this Routine. Check the connection and try again.
          </HomeProblem>
        )}
        <SettingsGroup caption="Instructions" footer={"To change it, tell " + bot.name + "."}>
          <Text selectable className="p-4 text-body text-fg">
            {routine.instructions}
          </Text>
        </SettingsGroup>
        {online && !routine.enabled && (
          <Button variant="secondary" onPress={props.onWrite}>
            {"Write to " + bot.name}
          </Button>
        )}
        {!online &&
          routine.enabled &&
          trigger?.kind === "schedule" &&
          nextRunAt !== null &&
          nextRunAt <= now && (
            <HomeText>
              {"Waits for " +
                computer +
                " since " +
                routineTime(nextRunAt, now) +
                ". Wake it or turn it on, and this starts by itself, once."}
            </HomeText>
          )}
        <RoutineHistory
          {...props}
          loading={loading}
          hits={hits}
          onRetry={disabled ? undefined : start}
        />
      </ScrollView>
      <View className="gap-2 px-4 pt-2" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        {reason ? (
          <HomeText>{reason}</HomeText>
        ) : unconfirmed ? (
          <HomeProblem>
            Could not confirm the start. Check what happened before trying again.
          </HomeProblem>
        ) : webhook && call !== undefined ? (
          <HomeText>{"Uses the last call, from " + routineTime(call, now) + "."}</HomeText>
        ) : null}
        {online && historyError && <Button onPress={props.onRefresh}>Try again</Button>}
        {online &&
          blocked === "model" &&
          !hits.some((h) => h.state.kind === "waiting" && h.state.reason === "model") && (
            <Button onPress={props.onModel}>Open Models</Button>
          )}
        <Button
          testID="routine-start"
          variant="secondary"
          disabled={disabled}
          loading={starting}
          onPress={start}
        >
          Start now
        </Button>
      </View>
    </View>
  );
}
