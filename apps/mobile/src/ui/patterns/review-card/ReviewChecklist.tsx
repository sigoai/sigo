import {
  checklistView,
  HIDE_COMMAND,
  NO_CHECKLIST,
  SHOW_COMMAND,
  VERDICT_LABEL,
  verdictBasis,
  type ChecklistItemView,
} from "@sigo/bots/contract";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { VerdictMark } from "./cardMarks.tsx";
import { CardSmallButton } from "./cardParts.tsx";

export function ReviewChecklist({
  items,
  foldsMet = false,
  onOpenPreview,
}: {
  readonly items: readonly ChecklistItemView[];
  /** What is met is one line with its tick, which a press opens (decision 0279). */
  readonly foldsMet?: boolean | undefined;
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const colors = useThemeColors();
  const [unfolded, setUnfolded] = useState(false);
  if (items.length === 0)
    return <Text className="mt-4 text-callout text-fg-muted">{NO_CHECKLIST}</Text>;
  const view = checklistView(items);
  const met = items.filter(({ verdict }) => verdict === "met");
  const { shown, folded } = foldsMet
    ? { shown: view.shown.filter(({ verdict }) => verdict !== "met"), folded: met }
    : view;
  return (
    <View accessibilityLabel="What you asked for" className="mt-2.5">
      {[...shown, ...(unfolded ? folded : [])].map((item) => (
        <ChecklistRow key={item.id} item={item} onOpenPreview={onOpenPreview} />
      ))}
      {folded.length > 0 && !unfolded && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
          onPress={() => setUnfolded(true)}
          className={`${foldsMet ? "gap-3" : "ml-[30px] gap-1.5"} min-h-[44px] flex-row items-center self-start active:opacity-70`}
        >
          {foldsMet && <VerdictMark verdict="met" size={18} />}
          <Text className="text-callout text-fg-muted">
            {foldsMet
              ? `${met.length > 1 && met.length === items.length ? "All " : ""}${met.length} checked`
              : `${folded.length} more ${folded.length === 1 ? "is" : "are"} met`}
          </Text>
          <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgSubtle} />
        </Pressable>
      )}
    </View>
  );
}

function ChecklistRow({
  item,
  onOpenPreview,
}: {
  readonly item: ChecklistItemView;
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const { verdict, text } = item;
  const met = verdict === "met";
  const words = (
    <>
      <View className="mt-0.5">
        <VerdictMark verdict={verdict} size={18} />
      </View>
      <Text
        accessibilityLabel={`${VERDICT_LABEL[verdict]}: ${text}`}
        className={`min-w-0 flex-1 text-callout text-fg ${met ? "" : "font-semibold"}`}
      >
        {text}
      </Text>
    </>
  );
  return (
    <View className="py-2">
      {met ? (
        // What proves it is one press away.
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          hitSlop={8}
          onPress={() => setOpen((shown) => !shown)}
          className="flex-row items-start gap-3 active:opacity-70"
        >
          {words}
        </Pressable>
      ) : (
        <View className="flex-row items-start gap-3">{words}</View>
      )}
      {(!met || open) && (
        <View className="pl-[30px]">
          <Text className="text-body text-fg-muted">{verdictBasis(item)}</Text>
          <WholeCommand item={item} />
          {verdict === "not_verified" && item.inPreview && onOpenPreview && (
            <CardSmallButton label={`Try it: ${text}`} onPress={onOpenPreview}>
              Try it
            </CardSmallButton>
          )}
        </View>
      )}
    </View>
  );
}

/** Only the start of a long command stands in the card. */
function WholeCommand({ item }: { readonly item: ChecklistItemView }) {
  const [whole, setWhole] = useState(false);
  if (item.verdict === "not_verified" || !item.wholeCommand) return null;
  return (
    <>
      {whole && (
        <View className="mt-2 rounded-[16px] bg-fill-faint px-[14px] py-3">
          <Text selectable className="font-mono text-label text-fg">
            {item.wholeCommand}
          </Text>
        </View>
      )}
      <CardSmallButton onPress={() => setWhole((open) => !open)}>
        {whole ? HIDE_COMMAND : SHOW_COMMAND}
      </CardSmallButton>
    </>
  );
}
