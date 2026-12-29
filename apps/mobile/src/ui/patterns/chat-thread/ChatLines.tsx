// The lines a step opens to, and the change a permission is for: output, part of a file, a diff (ChatLine).
import { ChatLineKind, type ChatLine } from "@sigo/daemon-protocol";
import { Text, View } from "react-native";

const MONO = "font-mono text-label leading-[19px]";

const TONES: Partial<Record<ChatLineKind, { readonly row: string; readonly text: string }>> = {
  [ChatLineKind.ADDED]: { row: "bg-fill-diff-added", text: "text-fg-diff-added" },
  [ChatLineKind.REMOVED]: { row: "bg-fill-diff-removed", text: "text-fg-diff-removed" },
  [ChatLineKind.HEAD]: { row: "", text: "text-fg" },
};
const PLAIN = { row: "", text: "text-fg-muted" };

export function ChatLines({ lines }: { readonly lines: readonly ChatLine[] }) {
  const plain = lines.every(({ kind, number }) => kind === ChatLineKind.PLAIN && number === 0);
  return (
    <View className="overflow-hidden rounded-[16px] bg-surface-card-plain py-[12px]">
      {plain ? (
        // One text, so a selection can go over several lines.
        <Text selectable className={`px-[14px] text-fg-muted ${MONO}`}>
          {lines.map(({ text }) => text).join("\n")}
        </Text>
      ) : (
        lines.map(({ text, number, kind }, index) => {
          const tone = TONES[kind] ?? PLAIN;
          return (
            // oxlint-disable-next-line react/no-array-index-key -- the lines of one detail never reorder
            <View key={index} className={`flex-row gap-[10px] px-[14px] ${tone.row}`}>
              {number > 0 && (
                <Text className={`min-w-[28px] text-right text-fg-subtle ${MONO}`}>{number}</Text>
              )}
              {kind === ChatLineKind.QUIET ? (
                <Text className="flex-1 text-label text-fg-muted">{text}</Text>
              ) : (
                <Text selectable className={`min-w-0 flex-1 ${MONO} ${tone.text}`}>
                  {text}
                </Text>
              )}
            </View>
          );
        })
      )}
    </View>
  );
}
