// `When an agent asks` in Bot settings (IOSBotChat `page=answers`, decision 0208): whom an agent's question goes to,
// and under it what Sigo makes sure and what it cannot. The host gives the bar with the title.
import {
  ANSWERING_TITLE,
  answeringLevels,
  answeringSentence,
  sigoGuarantees,
  type BotAutonomyLevel,
} from "@sigo/bots/contract";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon } from "../ui/index.ts";

export function BotAnsweringPage({
  botName,
  level,
  disabled = false,
  onChange,
}: {
  readonly botName: string;
  readonly level: BotAutonomyLevel;
  /** The level is being saved, or the computer cannot be reached. */
  readonly disabled?: boolean | undefined;
  readonly onChange: (level: BotAutonomyLevel) => void;
}) {
  const colors = useThemeColors();
  return (
    <View className="gap-6 px-4 pb-8 pt-2">
      <View className="gap-3">
        <Text className="px-1 text-body text-fg-muted">{answeringSentence(botName, level)}</Text>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={ANSWERING_TITLE}
          className="overflow-hidden rounded-[20px] bg-surface-card"
        >
          {answeringLevels(botName).map(({ id, label, about }, index) => {
            const checked = id === level;
            return (
              <Pressable
                key={id}
                accessibilityRole="radio"
                accessibilityLabel={`${label}. ${about}`}
                accessibilityState={{ checked, disabled }}
                disabled={disabled}
                onPress={() => {
                  if (!checked) onChange(id);
                }}
                className={`min-h-[60px] flex-row items-center gap-3 px-4 py-3 ${index > 0 ? "border-t border-line-hair" : ""}`}
              >
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-callout font-medium text-fg">{label}</Text>
                  <Text className="text-body text-fg-muted">{about}</Text>
                </View>
                <View className="size-5 items-center justify-center">
                  {checked && (
                    <Icon accessible={false} name="checkmark" size={18} color={colors.fg} />
                  )}
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>
      {sigoGuarantees(botName).map(({ title, lines }) => (
        <View key={title} className="gap-2 px-1">
          <Text accessibilityRole="header" className="text-label font-medium text-fg-muted">
            {title}
          </Text>
          {lines.map((line) => (
            <Text key={line} className="text-callout text-fg">
              {line}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}
