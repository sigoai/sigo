// The answers an agent offers, as rows with all their words (rules A2, A5): on the phone a hairline between them, on
// an iPad with a keyboard the number that chooses each. Several answers are ticked and leave with Send (rule A19).
import type { ChatOption } from "@sigo/daemon-protocol";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { useChatLook } from "../chat-thread/useChatLook.ts";
import type { ChatAnswering } from "./useChatAnswer.ts";

type OptionWords = Pick<ChatOption, "id" | "label" | "description">;

export function RequestOptions({
  answering,
  numbers = false,
  scrolls = true,
}: {
  readonly answering: Pick<ChatAnswering, "ticked" | "choose" | "ready"> & {
    readonly question:
      | { readonly several: boolean; readonly options: readonly OptionWords[] }
      | undefined;
  };
  /** The number keys choose: shows them. */
  readonly numbers?: boolean | undefined;
  /** A long list scrolls by itself; false where the page around it does. */
  readonly scrolls?: boolean | undefined;
}) {
  const { question, ticked, choose, ready } = answering;
  if (!question || question.options.length === 0) return null;
  const rows = question.options.map((option, index) => (
    <OptionRow
      key={option.id}
      option={option}
      ticked={question.several ? ticked.includes(option.id) : undefined}
      digit={numbers && index < 9 ? index + 1 : undefined}
      disabled={!ready}
      onPress={() => choose(option)}
    />
  ));
  if (!scrolls) return <View testID="request-options">{rows}</View>;
  return (
    <ScrollView
      testID="request-options"
      className="max-h-[272px] grow-0"
      keyboardShouldPersistTaps="always"
      alwaysBounceVertical={false}
    >
      {rows}
    </ScrollView>
  );
}

function OptionRow({
  option,
  ticked,
  digit,
  disabled,
  onPress,
}: {
  readonly option: OptionWords;
  readonly ticked: boolean | undefined;
  readonly digit: number | undefined;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const { tap } = useChatLook();
  const { id, label, description } = option;
  return (
    <Pressable
      testID={`request-option-${id}`}
      accessibilityRole={ticked === undefined ? "button" : "checkbox"}
      accessibilityLabel={digit === undefined ? label : `${label}, key ${digit}`}
      {...(description !== "" && { accessibilityHint: description })}
      accessibilityState={{ disabled, ...(ticked !== undefined && { checked: ticked }) }}
      disabled={disabled}
      onPress={onPress}
      className="active:bg-fill-selected"
    >
      <View className="mx-[18px] h-[0.5px] bg-line-hair" />
      <View
        className={`flex-row items-start py-[13px] pr-[18px] ${tap} ${digit === undefined ? "gap-[12px] pl-[18px]" : "pl-[4px]"}`}
      >
        {digit !== undefined && (
          <Text className="w-[44px] text-center text-body tabular-nums leading-[22px] text-fg-muted">
            {digit}
          </Text>
        )}
        {ticked !== undefined && (
          <View
            className={`h-[22px] w-[22px] items-center justify-center rounded-[7px] ${digit === undefined ? "" : "mr-[12px]"} ${ticked ? "bg-fill-primary" : "border-[1.5px] border-line-control"}`}
          >
            {ticked && <Icon name="checkmark" size={14} color={colors.fgOnPrimary} />}
          </View>
        )}
        <View className="min-w-0 flex-1">
          <Text className="text-title font-medium text-fg">{label}</Text>
          {description !== "" && <Text className="text-body text-fg-muted">{description}</Text>}
        </View>
      </View>
    </Pressable>
  );
}
