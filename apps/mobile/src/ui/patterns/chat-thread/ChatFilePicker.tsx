// `@` suggestions above the Chat composer (IOSChat board, composer `mention`; decisions 0090, 0094): files and folders
// of the terminal's root, tap to insert. Presentation only: the thread finds them and inserts the pick.
import type { ChatFileMatch } from "@sigo/files/client";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

export function ChatFilePicker({
  files,
  onPick,
}: {
  readonly files: readonly ChatFileMatch[];
  readonly onPick: (file: ChatFileMatch) => void;
}) {
  const colors = useThemeColors();
  return (
    <View
      accessibilityRole="list"
      accessibilityLabel="Files"
      testID="chat-file-picker"
      className="mx-[12px] rounded-[20px] bg-surface-float p-[6px]"
    >
      {files.map((file) => (
        <Pressable
          key={file.mention}
          accessibilityRole="button"
          accessibilityLabel={file.dir ? `${file.name}, ${file.dir}` : file.name}
          onPress={() => onPick(file)}
          className="h-[44px] flex-row items-center gap-[10px] rounded-[14px] px-[10px] active:bg-fill-selected"
        >
          <Icon
            name={file.folder ? "folder-open-outline" : "document-text-outline"}
            size={15}
            color={colors.fgMuted}
          />
          <Text className="shrink-0 font-mono text-[14px] text-fg">{file.name}</Text>
          <Text numberOfLines={1} className="min-w-0 flex-1 text-[13px] text-fg-subtle">
            {file.dir}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
