// Bot home settings panel: model settings, connectors, autonomy level, guardrails, pause, and delete.
import {
  ANSWERING_TITLE,
  answeringLevels,
  type BotAutonomyLevel,
  type BotSummary,
} from "@sigo/bots/contract";
import type { FreshStart } from "@sigo/bots/headless";
import type { ReactNode } from "react";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon, Toggle, useSheet } from "../ui/index.ts";
import { BotAnsweringPage } from "./bot-answering-page.tsx";
import { BotFreshStartSheet } from "./bot-fresh-start-sheet.tsx";

type FailurePlace = "autonomy" | "guardrails" | "actions";

export function BotHomeSettings({
  bot,
  modelSettings,
  connectors,
  freshStart,
  onFreshStarted,
  onUpdateAutonomy,
  onToggleGuardrail,
  onTogglePause,
  onDeleteBot,
}: {
  readonly bot: BotSummary;
  readonly modelSettings: ReactNode;
  readonly connectors: ReactNode;
  readonly freshStart: FreshStart;
  readonly onFreshStarted: () => void;
  readonly onUpdateAutonomy: (level: BotAutonomyLevel) => Promise<void>;
  readonly onToggleGuardrail: (ruleId: string, enabled: boolean) => Promise<void>;
  readonly onTogglePause: () => Promise<void>;
  readonly onDeleteBot: () => Promise<void>;
}) {
  const colors = useThemeColors();
  const freshStartSheet = useSheet();
  const [answersOpen, setAnswersOpen] = useState(false);
  /** The level that is being saved. */
  const [saving, setSaving] = useState<BotAutonomyLevel>();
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
  const level = saving ?? bot.autonomyLevel;

  async function changeLevel(next: BotAutonomyLevel) {
    setSaving(next);
    await change("autonomy", "change whom an agent asks", () => onUpdateAutonomy(next));
    setSaving(undefined);
  }

  if (answersOpen)
    return (
      <View testID="bot-home-answers" className="gap-1">
        <Pressable
          testID="bot-home-answers-back"
          accessibilityRole="button"
          accessibilityLabel="Back to Bot settings"
          onPress={() => setAnswersOpen(false)}
          className="min-h-[44px] flex-row items-center gap-1.5"
        >
          <Icon accessible={false} name="chevron-back" size={18} color={colors.fg} />
          <Text accessibilityRole="header" className="text-title font-semibold text-fg">
            {ANSWERING_TITLE}
          </Text>
        </Pressable>
        <BotAnsweringPage
          botName={bot.name}
          level={level}
          disabled={saving !== undefined}
          onChange={(next) => void changeLevel(next)}
        />
        {failureAt("autonomy")}
      </View>
    );

  return (
    <View testID="bot-home-settings" className="gap-3">
      {modelSettings}
      {connectors}
      <Pressable
        testID="bot-home-answers-row"
        accessibilityRole="button"
        onPress={() => setAnswersOpen(true)}
        className="min-h-[52px] flex-row items-center gap-2 rounded-card bg-surface-card px-3.5"
      >
        <Text className="flex-1 text-body text-fg">{ANSWERING_TITLE}</Text>
        <Text className="text-body text-fg-muted">
          {answeringLevels(bot.name).find(({ id }) => id === level)?.label}
        </Text>
        <Icon accessible={false} name="chevron-forward" size={14} color={colors.fgSubtle} />
      </Pressable>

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
          <View className="gap-2">
            <Text testID="bot-home-delete-description" className="text-body text-fg-muted">
              Its Tasks are assigned to you. Work in progress continues. Its conversation and memory
              are deleted.
            </Text>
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
