import { ActivityIndicator, Image, Pressable, ScrollView, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

export interface ChatImageAttachmentsProps {
  readonly items: readonly {
    readonly id: string;
    readonly uri: string;
    readonly status: "uploading" | "ready" | "failed";
  }[];
  readonly onRemove: (id: string) => void;
}

export function ChatImageAttachments({ items, onRemove }: ChatImageAttachmentsProps) {
  const colors = useThemeColors();
  return (
    <ScrollView
      horizontal
      className="h-[78px] grow-0"
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      contentContainerClassName="gap-[8px] px-[14px] pb-[4px] pt-[10px]"
    >
      {items.map(({ id, uri, status }, index) => (
        <View key={id} className="h-[64px] w-[64px]">
          {uri ? (
            <Image
              accessibilityLabel={`Image ${index + 1}`}
              source={{ uri }}
              className="h-full w-full rounded-xl bg-fill-strong"
            />
          ) : (
            <View className="h-full w-full items-center justify-center rounded-xl bg-fill-strong">
              <Icon name="image-outline" size={20} color={colors.fgMuted} />
            </View>
          )}
          {status !== "ready" && (
            <View
              accessibilityLabel={status === "uploading" ? "Uploading image" : "Upload failed"}
              className="absolute inset-0 items-center justify-center rounded-xl bg-fill-scrim"
              pointerEvents="none"
            >
              {status === "uploading" ? (
                <ActivityIndicator color={colors.fgOnPrimary} />
              ) : (
                <Icon name="warning-outline" size={22} color={colors.fgOnPrimary} />
              )}
            </View>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove image ${index + 1}`}
            onPress={() => onRemove(id)}
            className="absolute -right-1 -top-1 h-[44px] w-[44px] items-end justify-start"
          >
            <View className="h-[22px] w-[22px] items-center justify-center rounded-full border-[0.5px] border-line-hair bg-surface-float">
              <Icon name="close" size={12} color={colors.fg} />
            </View>
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}
