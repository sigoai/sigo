import type { BotActionTarget } from "@sigo/bots/headless";
import type { RoutineSummary } from "@sigo/routines/contract";
import {
  clockTime,
  dayLabel,
  formatRoutineTrigger,
  localOffsetMinutes,
  useBotRoutines,
} from "@sigo/routines/headless";
import { Pressable, Text, View } from "react-native";

import { Button, SettingsGroup, Skeleton, SkeletonList, Toggle } from "../ui/index.ts";
import { HomeProblem, HomeText } from "./bot-home-parts.tsx";

export function routineTime(time: number, now: number) {
  return dayLabel(time, now) + ", " + clockTime(time);
}

export function routineLabel(routine: RoutineSummary, now: number) {
  if (!routine.enabled) return routine.disabledReason ?? "Off";
  if (routine.nextRunAt !== null) return "Next: " + routineTime(routine.nextRunAt, now);
  return routine.trigger
    ? formatRoutineTrigger(routine.trigger, localOffsetMinutes())
    : "Nothing to watch";
}

export function RoutineSwitch({
  routine,
  onToggle,
  online,
}: {
  readonly routine: RoutineSummary;
  readonly onToggle: (enabled: boolean) => void;
  readonly online: boolean;
}) {
  const disabled = !online || !routine.trigger || (!routine.enabled && !routine.canEnable);
  return (
    <Toggle
      accessibilityLabel={"Switch " + routine.name}
      disabled={disabled}
      on={routine.enabled}
      onChange={(enabled) => {
        if (!disabled) onToggle(enabled);
      }}
    />
  );
}

export function BotRoutineList({
  target,
  bot,
  online,
  now,
  onOpen,
  onWrite,
}: {
  readonly target: BotActionTarget;
  readonly bot: { id: string; name: string };
  readonly online: boolean;
  readonly now: number;
  readonly onOpen: (routine: RoutineSummary) => void;
  readonly onWrite: () => void;
}) {
  const list = useBotRoutines(target.environmentKey, target.rpc, bot.id, online);
  const rows = list.data?.routines.filter((row) => row.botId === bot.id);
  return (
    <View className="gap-4">
      {!online ? (
        <HomeText>Computer offline</HomeText>
      ) : list.isLoading ? (
        <SettingsGroup onSheet>
          <SkeletonList
            count={3}
            accessibilityLabel="Loading Routines"
            renderItem={() => (
              <View className="min-h-[72px] justify-center gap-2.5 px-4">
                <Skeleton className="h-3 w-[54%] rounded-full" />
                <Skeleton className="h-2.5 w-[36%] rounded-full" />
              </View>
            )}
          />
        </SettingsGroup>
      ) : list.isError ? (
        <Button onPress={list.invalidate}>Try loading Routines again</Button>
      ) : null}
      {list.toggle.isError && (
        <HomeProblem>
          Could not change this Routine. Check the connection and try again.
        </HomeProblem>
      )}
      {rows && rows.length > 0 ? (
        <SettingsGroup onSheet footer={"To add or change one, tell " + bot.name + "."}>
          {rows.map((row) => (
            <View key={row.id} className="flex-row items-center gap-3 px-4 py-3">
              <Pressable
                className="min-h-12 flex-1 justify-center"
                accessibilityRole="button"
                accessibilityLabel={row.name}
                onPress={() => onOpen(row)}
              >
                <Text className="text-body text-fg">{row.name}</Text>
                <Text className="text-label text-fg-muted">{routineLabel(row, now)}</Text>
              </Pressable>
              <RoutineSwitch
                routine={row}
                online={online && !list.toggle.isPending}
                onToggle={(enabled) =>
                  list.toggle.mutate({ routineId: row.id, expectedVersion: row.version, enabled })
                }
              />
            </View>
          ))}
        </SettingsGroup>
      ) : (
        online &&
        rows && (
          <>
            <HomeText>
              {"What " + bot.name + " does at a set time, or when something happens."}
            </HomeText>
            <Button onPress={onWrite}>{"Write to " + bot.name}</Button>
            <HomeText>{"To add one, tell " + bot.name + " what to do and when."}</HomeText>
          </>
        )
      )}
    </View>
  );
}
