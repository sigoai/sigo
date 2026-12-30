// The answers to what the agent asks, over the keys of its terminal, with the number that the terminal shows
// (IOSTerminal `question`; rules A2, A5, T11, T19). They take the whole width and scroll sideways, and one wider than the page wraps.
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { TabLight } from "../../primitives/tab-light/TabLight.tsx";
import type { ChatAnswering } from "../request-card/useChatAnswer.ts";

const EDGE = 16;

export function TerminalChoices({
  answering: { question, ready, problem, choose },
}: {
  readonly answering: Pick<ChatAnswering, "question" | "ready" | "problem" | "choose">;
}) {
  const ios = useMobilePlatform() === "ios";
  const [width, setWidth] = useState<number>();
  if (!question) return null;
  return (
    // The light stands 14 px above what it belongs to.
    <View
      testID="terminal-choices-area"
      className="mt-[14px]"
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    >
      <TabLight />
      {problem !== "" && (
        <Text accessibilityLiveRegion="polite" className="px-[16px] pb-[8px] text-body text-danger">
          {problem}
        </Text>
      )}
      <ScrollView
        horizontal
        testID="terminal-choices"
        accessibilityLabel={question.text}
        showsHorizontalScrollIndicator={false}
        alwaysBounceHorizontal={false}
        keyboardShouldPersistTaps="always"
        contentContainerStyle={{ paddingHorizontal: EDGE }}
        contentContainerClassName="gap-[6px]"
      >
        {question.options.map((option, index) => (
          <Pressable
            key={option.id}
            testID={`terminal-choice-${option.id}`}
            accessibilityRole="button"
            accessibilityLabel={`${index + 1}, ${option.label}`}
            {...(option.description !== "" && { accessibilityHint: option.description })}
            accessibilityState={{ disabled: !ready }}
            disabled={!ready}
            onPress={() => choose(option)}
            className={`flex-row items-center gap-[7px] bg-fill-strong px-[14px] py-[10px] active:opacity-70 ${ios ? "min-h-[44px] rounded-[22px]" : "min-h-[48px] rounded-[16px]"}`}
            {...(width !== undefined && { style: { maxWidth: width - 2 * EDGE } })}
          >
            <Text className="text-body tabular-nums text-fg-muted">{index + 1}</Text>
            <Text className="shrink text-body font-medium text-fg">{option.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}
