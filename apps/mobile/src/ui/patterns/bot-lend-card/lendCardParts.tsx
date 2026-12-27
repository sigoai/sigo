// What the cards about Lent terminals and the details of a Task have in common (board BotLendCard).
import type { TaskWordsView } from "@sigo/bots/contract";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

export function Surface({
  label,
  testID,
  children,
}: {
  readonly label: string;
  readonly testID: string;
  readonly children: ReactNode;
}) {
  return (
    <View
      testID={testID}
      accessibilityLabel={label}
      className="rounded-3xl bg-surface-card px-[18px] pb-[18px] pt-4"
    >
      {children}
    </View>
  );
}

export function Title({ children }: { readonly children: string }) {
  return (
    <Text accessibilityRole="header" className="text-title-lg font-semibold text-fg">
      {children}
    </Text>
  );
}

/** The words of a Task, as they are read. `TaskFields` edits the same ones. */
export function TaskWords({ view: { about, checks, title } }: { readonly view: TaskWordsView }) {
  const colors = useThemeColors();
  return (
    <View className="mt-3">
      <Title>{title}</Title>
      {about !== "" && <Text className="mt-1.5 text-title text-fg-muted">{about}</Text>}
      {checks.length > 0 && (
        <>
          <Text className="mb-1 mt-4 text-label font-medium text-fg-muted">Done when</Text>
          {[...new Set(checks)].map((check) => (
            <View key={check} className="flex-row items-start gap-3 py-1.5">
              <View className="mt-[3px]">
                <Icon accessible={false} name="ellipse-outline" size={16} color={colors.fgSubtle} />
              </View>
              <Text className="min-w-0 flex-1 text-title text-fg">{check}</Text>
            </View>
          ))}
        </>
      )}
    </View>
  );
}
