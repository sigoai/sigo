// Attachment chip above the composer's input: file name, size or status, remove button, and a note line below.
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

/** Selected or uploaded attachment. */
export interface ChatComposerAttachment {
  readonly fileName: string;
  /** Muted detail on the right: file size, or caller-provided "Uploading..." while in progress. */
  readonly detail: string;
  /** Line below the chip: security note, or limit/failure error. */
  readonly note: string;
  /** Error state: red border on chip and danger color for note. */
  readonly invalid?: boolean;
  readonly onRemove: () => void;
}

export function ChatComposerAttachmentChip({
  attachment,
  testID,
}: {
  readonly attachment: ChatComposerAttachment;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  return (
    <View testID={`${testID}-upload`} className="gap-[6px] px-[4px]">
      <View
        testID={`${testID}-upload-chip`}
        className={`h-[36px] max-w-full flex-row items-center gap-[8px] self-start rounded-full bg-surface-card pl-[12px] pr-[4px] ${
          attachment.invalid ? "border border-danger" : ""
        }`}
      >
        <Icon
          name="document-text-outline"
          size={15}
          color={attachment.invalid ? colors.danger : colors.fgSubtle}
        />
        <Text
          testID={`${testID}-upload-name`}
          numberOfLines={1}
          className="min-w-0 shrink text-body font-semibold text-fg"
        >
          {attachment.fileName}
        </Text>
        <Text testID={`${testID}-upload-detail`} className="shrink-0 text-label text-fg-subtle">
          {attachment.detail}
        </Text>
        <Pressable
          testID={`${testID}-upload-remove`}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${attachment.fileName}`}
          onPress={attachment.onRemove}
          className="h-[28px] w-[28px] shrink-0 items-center justify-center"
        >
          <Icon name="close" size={12} color={colors.fgSubtle} />
        </Pressable>
      </View>
      <Text
        testID={`${testID}-upload-note`}
        className={`text-label ${attachment.invalid ? "text-danger" : "text-fg-subtle"}`}
      >
        {attachment.note}
      </Text>
    </View>
  );
}
