import {
  checklistView,
  HIDE_COMMAND,
  NO_CHECKLIST,
  SHOW_COMMAND,
  unprovenMark,
  VERDICT_LABEL,
  verdictBasis,
  type ChecklistItemView,
} from "@sigo/bots/contract";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { CardLabel, CardSmallButton, VerdictMark } from "./cardParts.tsx";

export function ReviewChecklist({
  items,
  onOpenPreview,
}: {
  readonly items: readonly ChecklistItemView[];
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const colors = useThemeColors();
  const [unfolded, setUnfolded] = useState(false);
  if (items.length === 0)
    return <Text className="mt-4 text-callout text-fg-muted">{NO_CHECKLIST}</Text>;
  const { shown, folded, notMet } = checklistView(items);
  const mark = unprovenMark(items);
  return (
    <>
      {mark && (
        <View className="mt-3.5 flex-row items-center gap-2 self-start rounded-full bg-fill-strong py-1.5 pl-2 pr-3">
          <VerdictMark verdict={notMet > 0 ? "not_met" : "not_verified"} size={16} />
          <Text className="text-body font-semibold text-fg">{mark}</Text>
        </View>
      )}
      <CardLabel>What you asked for</CardLabel>
      {[...shown, ...(unfolded ? folded : [])].map((item) => (
        <ChecklistRow key={item.id} item={item} onOpenPreview={onOpenPreview} />
      ))}
      {folded.length > 0 && !unfolded && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
          onPress={() => setUnfolded(true)}
          className="ml-[28px] min-h-[44px] flex-row items-center gap-1.5 self-start"
        >
          <Text className="text-callout text-fg-muted">
            {`${folded.length} more ${folded.length === 1 ? "is" : "are"} met`}
          </Text>
          <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgSubtle} />
        </Pressable>
      )}
    </>
  );
}

function ChecklistRow({
  item,
  onOpenPreview,
}: {
  readonly item: ChecklistItemView;
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const met = item.verdict === "met";
  const [whole, setWhole] = useState(false);
  return (
    <View className="flex-row items-start gap-2.5 py-2">
      <View className="mt-0.5">
        <VerdictMark verdict={item.verdict} size={18} />
      </View>
      <View className="min-w-0 flex-1">
        <Text className={`text-callout text-fg ${met ? "" : "font-semibold"}`}>{item.text}</Text>
        <Text className="text-body text-fg-muted">
          {verdictBasis(item, onOpenPreview !== undefined)}
        </Text>
        {item.verdict !== "not_verified" && item.wholeCommand && (
          <>
            {whole && (
              <View className="rounded-row mt-2 bg-fill-faint px-3 py-2.5">
                <Text selectable className="font-mono text-label text-fg">
                  {item.wholeCommand}
                </Text>
              </View>
            )}
            <CardSmallButton onPress={() => setWhole((open) => !open)}>
              {whole ? HIDE_COMMAND : SHOW_COMMAND}
            </CardSmallButton>
          </>
        )}
        {item.verdict === "not_verified" && item.inPreview && onOpenPreview && (
          <CardSmallButton onPress={onOpenPreview}>Open preview</CardSmallButton>
        )}
      </View>
      <Text className={`mt-0.5 text-label ${met ? "text-fg-muted" : "font-semibold text-fg"}`}>
        {VERDICT_LABEL[item.verdict]}
      </Text>
    </View>
  );
}
