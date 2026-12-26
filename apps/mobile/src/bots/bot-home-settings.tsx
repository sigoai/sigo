// Bot home settings panel: model settings, autonomy level, guardrails, pause, and delete.
import type { BotAutonomyLevel, BotSummary } from "@sigo/bots/contract";
import { BOT_AUTONOMY_LEVELS } from "@sigo/bots/contract";
import type { FreshStart } from "@sigo/bots/headless";
import type { ReactNode } from "react";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon, Toggle, useSheet } from "../ui/index.ts";
import { BotFreshStartSheet } from "./bot-fresh-start-sheet.tsx";

const AUTONOMY_LABELS: Record<BotAutonomyLevel, string> = {
  answer_for_me: "Answer for me",
  ask_everything: "Ask me everything",
};

type FailurePlace = "autonomy" | "guardrails" | "actions";

export function BotHomeSettings({
  bot,
  modelSettings,
  freshStart,
  onFreshStarted,
  onUpdateAutonomy,
  onToggleGuardrail,
  onTogglePause,
  onDeleteBot,
}: {
  readonly bot: BotSummary;
  readonly modelSettings: ReactNode;
  readonly freshStart: FreshStart;
  readonly onFreshStarted: () => void;
  readonly onUpdateAutonomy: (level: BotAutonomyLevel) => Promise<void>;
  readonly onToggleGuardrail: (ruleId: string, enabled: boolean) => Promise<void>;
  readonly onTogglePause: () => Promise<void>;
  readonly onDeleteBot: () => Promise<void>;
}) {
  const colors = useThemeColors();
  const freshStartSheet = useSheet();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [failure, setFailure] = useState<{ readonly at: FailurePlace; readonly text: string }>();

  async function change(at: FailurePlace, what: string, action: () => Promise<void>) {
    setFailure(undefined);
    try {
      await action();
    } catch {
      setFailure({
        at,
        text: `Could not ${what}. Check the connection to this Bot and try again.`,
      });
    }
  }

  // Shown under the group that was tapped, so it is on screen next to the control that did not change.
  const failureAt = (at: FailurePlace) =>
    failure?.at === at && (
      <Callout tone="destructive" alert testID="bot-home-settings-error">
        {failure.text}
      </Callout>
    );
  return (
    <View testID="bot-home-settings" className="gap-3">
      {modelSettings}
      <View className="gap-2 rounded-card bg-surface-card p-3.5">
        <Text className="text-label font-semibold text-fg-muted">When an agent asks</Text>
        <Text className="text-label text-fg-subtle">
          {`${bot.name} answers this agent for you. The agent keeps your access; Sigo does not sandbox it.`}
        </Text>
        {BOT_AUTONOMY_LEVELS.map((level) => (
          <Pressable
            key={level}
            testID={`bot-autonomy-${level}`}
            accessibilityRole="radio"
            accessibilityState={{ selected: bot.autonomyLevel === level }}
            onPress={() =>
              void change("autonomy", "change the autonomy level", () => onUpdateAutonomy(level))
            }
            className="min-h-[40px] flex-row items-center justify-between rounded-xl px-2"
          >
            <Text className="text-body text-fg">{AUTONOMY_LABELS[level]}</Text>
            {bot.autonomyLevel === level && (
              <Icon accessible={false} name="checkmark" size={16} color={colors.accent} />
            )}
          </Pressable>
        ))}
      </View>
      {failureAt("autonomy")}

      <View className="gap-2 rounded-card bg-surface-card p-3.5">
        <Text className="text-label font-semibold text-fg-muted">Guardrails</Text>
        {bot.guardrails.map((rule) => (
          <View key={rule.id} className="min-h-[40px] flex-row items-center justify-between gap-3">
            <Text className="flex-1 text-body text-fg">{rule.label}</Text>
            <Toggle
              on={rule.enabled}
              accessibilityLabel={rule.label}
              onChange={(next) =>
                void change("guardrails", "change this guardrail", () =>
                  onToggleGuardrail(rule.id, next),
                )
              }
            />
          </View>
        ))}
      </View>
      {failureAt("guardrails")}

      <View className="gap-2">
        <Button
          variant="secondary"
          full
          testID="bot-fresh-start-button"
          onPress={() => {
            freshStart.reset();
            void freshStartSheet.present();
          }}
        >
          Start fresh…
        </Button>
        <Button
          variant="secondary"
          full
          testID="bot-home-pause-toggle"
          onPress={() =>
            void change(
              "actions",
              `${bot.status === "paused" ? "resume" : "pause"} ${bot.name}`,
              onTogglePause,
            )
          }
        >
          {bot.status === "paused" ? "Resume Bot" : "Pause Bot"}
        </Button>
        {confirmDelete ? (
          <View className="flex-row gap-2">
            <Button variant="secondary" full onPress={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              full
              testID="bot-home-delete-confirm"
              onPress={() => void change("actions", `delete ${bot.name}`, onDeleteBot)}
            >
              Confirm delete
            </Button>
          </View>
        ) : (
          <Button
            variant="destructive"
            full
            testID="bot-home-delete-button"
            onPress={() => setConfirmDelete(true)}
          >
            Delete Bot
          </Button>
        )}
        {failureAt("actions")}
      </View>
      <BotFreshStartSheet
        controller={freshStartSheet}
        botName={bot.name}
        freshStart={freshStart}
        onDone={() => {
          freshStartSheet.cancel();
          onFreshStarted();
        }}
      />
    </View>
  );
}
