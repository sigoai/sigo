// `@` suggestions above the Chat composer (IOSChat board, composer `mention`; decisions 0090, 0094): files and folders
// of the terminal's root, tap to insert. Presentation only: the thread finds them and inserts the pick.
import type { ChatFileMatch } from "@sigo/files/client";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { GlassBackdrop } from "../../primitives/glass-backdrop/GlassBackdrop.tsx";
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
      className="mx-[12px] overflow-hidden rounded-[20px] p-[6px]"
    >
      <GlassBackdrop shape={{ cornerRadius: 20 }} />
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
          <Text numberOfLines={1} className="max-w-[58%] font-mono text-keycap text-fg">
            <MatchName file={file} />
          </Text>
          <Text numberOfLines={1} className="min-w-0 flex-1 text-[13px] text-fg-subtle">
            {file.dir}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function MatchName({ file }: { readonly file: ChatFileMatch }) {
  const matches = file.matches ?? [];
  const parts = matches.map(([start, end], index) => ({
    start,
    before: file.name.slice(matches[index - 1]?.[1] ?? 0, start),
    match: file.name.slice(start, end),
  }));
  return (
    <>
      {parts.map(({ start, before, match }) => (
        <Text key={start}>
          {before}
          <Text className="font-semibold text-accent underline">{match}</Text>
        </Text>
      ))}
      {file.name.slice(matches.at(-1)?.[1] ?? 0)}
    </>
  );
}
