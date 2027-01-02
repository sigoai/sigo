// The answers an agent offers, as soft blocks with all their words, all alike (rules A2, A5, T11). The number that
// chooses one stands in it only while a keyboard is attached. Several answers are ticked and leave with Send (rule A19).
import type { ChatOption } from "@sigo/daemon-protocol";
import { ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Press } from "../../primitives/press/Press.tsx";
import { useChatLook } from "../chat-thread/useChatLook.ts";
import type { ChatAnswering } from "./useChatAnswer.ts";

type OptionWords = Pick<ChatOption, "id" | "label" | "description">;

/** The blocks share the left edge of the question over them. */
const BLOCKS = "gap-[8px] px-[18px] pb-[8px]";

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
  if (!scrolls)
    return (
      <View testID="request-options" className={BLOCKS}>
        {rows}
      </View>
    );
  return (
    <ScrollView
      testID="request-options"
      className="max-h-[272px] grow-0"
      contentContainerClassName={BLOCKS}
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
    <Press
      testID={`request-option-${id}`}
      accessibilityRole={ticked === undefined ? "button" : "checkbox"}
      accessibilityLabel={digit === undefined ? label : `${label}, key ${digit}`}
      {...(description !== "" && { accessibilityHint: description })}
      accessibilityState={{ disabled, ...(ticked !== undefined && { checked: ticked }) }}
      disabled={disabled}
      onPress={onPress}
      className={`flex-row items-center gap-[12px] rounded-[16px] bg-fill-key px-[16px] py-[13px] active:bg-fill-key-active ${tap}`}
    >
      {digit !== undefined && (
        <Text className="w-[18px] text-body tabular-nums text-fg-muted">{digit}</Text>
      )}
      {ticked !== undefined && (
        <View
          className={`h-[22px] w-[22px] items-center justify-center rounded-[7px] ${ticked ? "bg-fill-primary" : "border-[1.5px] border-line-control"}`}
        >
          {ticked && <Icon name="checkmark" size={14} color={colors.fgOnPrimary} />}
        </View>
      )}
      <View className="min-w-0 flex-1 gap-[2px]">
        <Text className="text-title font-normal text-fg">{label}</Text>
        {description !== "" && <Text className="text-body text-fg-muted">{description}</Text>}
      </View>
    </Press>
  );
}
