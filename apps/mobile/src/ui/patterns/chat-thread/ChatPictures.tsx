// The pictures that go with a message, above its text in the field (IOSChat `image`).
import { ActivityIndicator, Image, Pressable, ScrollView, View } from "react-native";

import { useElevations } from "../../../platform/theme/elevation.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

export interface ChatPicture {
  readonly id: string;
  readonly uri: string;
  /** What the upload returned, for the message that takes it. */
  readonly savedAs?: string | undefined;
  readonly failed?: boolean | undefined;
}

export function ChatPictures({
  pictures,
  onRemove,
}: {
  readonly pictures: readonly ChatPicture[];
  readonly onRemove: (id: string) => void;
}) {
  const colors = useThemeColors();
  const { overlay } = useElevations();
  return (
    <ScrollView
      horizontal
      className="grow-0"
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      contentContainerClassName="gap-[8px] px-[14px] pb-[2px] pt-[10px]"
    >
      {pictures.map(({ id, uri, savedAs, failed }, index) => {
        const name = `Picture ${index + 1}`;
        const state = failed ? ", not sent" : savedAs === undefined ? ", being sent" : "";
        return (
          <View key={id} className="h-[72px] w-[72px]">
            <Image
              accessibilityLabel={`${name}${state}`}
              source={{ uri }}
              className="h-full w-full rounded-[16px] bg-fill-regular"
            />
            {state !== "" && (
              <View
                className="absolute inset-0 items-center justify-center rounded-[16px] bg-fill-scrim"
                pointerEvents="none"
              >
                {failed ? (
                  <Icon name="warning-outline" size={22} color={colors.fgOnPrimary} />
                ) : (
                  <ActivityIndicator color={colors.fgOnPrimary} />
                )}
              </View>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove picture ${index + 1}`}
              onPress={() => onRemove(id)}
              className="absolute -right-[10px] -top-[10px] h-[44px] w-[44px] items-center justify-center"
            >
              <View
                className="h-[24px] w-[24px] items-center justify-center rounded-full bg-surface-modal"
                style={{ boxShadow: overlay }}
              >
                <Icon name="close" size={12} color={colors.fg} />
              </View>
            </Pressable>
          </View>
        );
      })}
    </ScrollView>
  );
}
