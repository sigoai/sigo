import { rememberedWords, type MemoryReceipt } from "@sigo/bots/contract";
import { Pressable, Text, View } from "react-native";

/**
 * What the Bot wrote into Memory, where it happened (IOSBotChat `remembered`, decision 0255). The words open Memory, and
 * Undo is there as long as the line is there unchanged.
 */
export function RememberedLine({
  receipt,
  onOpen,
  onForget,
}: {
  readonly receipt: MemoryReceipt;
  readonly onOpen: () => void;
  readonly onForget: (() => void) | undefined;
}) {
  const words = rememberedWords(receipt);
  return (
    <View testID="bot-remembered" className="-my-3 flex-row items-center gap-2 px-[16px]">
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Opens Memory"
        onPress={onOpen}
        className="min-h-[44px] shrink justify-center"
      >
        <Text className="text-body text-fg-muted">{`Remembered: ${words}`}</Text>
      </Pressable>
      {onForget && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Undo: forget ${words}`}
          onPress={onForget}
          className="min-h-[44px] min-w-[44px] items-center justify-center px-1"
        >
          <Text className="text-body font-semibold text-fg">Undo</Text>
        </Pressable>
      )}
    </View>
  );
}
