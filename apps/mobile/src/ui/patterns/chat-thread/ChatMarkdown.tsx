// What an agent or a Bot wrote, at phone size (IOSChat, IOSBotChat). Both read the same; a Bot's stands in a bubble.
// Code blocks and tables scroll sideways instead of wrapping.
import { memo, useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { openLink } from "../../../platform/open-link.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { ChatCodeBlock } from "./ChatCodeBlock.tsx";
import { updateChatMarkdown, type ChatBlock, type ChatInline } from "./chatMarkdown.ts";
import { useChatLook } from "./useChatLook.ts";

const INLINE_CLASS: Record<Exclude<ChatInline["kind"], "text">, string> = {
  code: "bg-fill-strong font-mono text-[15px]",
  bold: "font-semibold",
  em: "italic",
  link: "text-accent underline",
};
/** Text inside text has no padding: a small space that does not break stands at both ends of code. */
const CODE_EDGE = <Text className="text-[8px]">{"\u00a0"}</Text>;

function Inlines({ inlines }: { readonly inlines: readonly ChatInline[] }) {
  return inlines.map((inline, index) =>
    inline.kind === "text" && !inline.struck ? (
      inline.text
    ) : (
      <Text
        // oxlint-disable-next-line react/no-array-index-key -- inlines of one block are parsed in source order
        key={index}
        className={[
          inline.kind !== "text" && INLINE_CLASS[inline.kind],
          inline.bold && "font-semibold",
          inline.italic && "italic",
          inline.struck && "line-through",
        ]
          .filter(Boolean)
          .join(" ")}
        {...(inline.href && {
          accessibilityRole: "link",
          onPress: () => void openLink(inline.href ?? ""),
        })}
      >
        {inline.kind === "code" && CODE_EDGE}
        {inline.text}
        {inline.kind === "code" && CODE_EDGE}
      </Text>
    ),
  );
}

function Block({
  block,
  bubble,
  onSheet,
}: {
  readonly block: ChatBlock;
  readonly bubble: boolean;
  readonly onSheet: boolean;
}) {
  const look = useChatLook();
  const { reading } = look;
  // What lies in a bubble has its color, so code and tables there take the page's. A sheet has it too in dark.
  const ground = bubble
    ? "bg-surface-canvas"
    : onSheet
      ? "bg-fill-regular"
      : "bg-surface-card-plain";
  switch (block.kind) {
    case "heading":
      return (
        <Text accessibilityRole="header" className={`text-title-lg text-fg ${look.strong}`}>
          <Inlines inlines={block.inlines} />
        </Text>
      );
    case "paragraph":
      return (
        <Text selectable={!bubble} className={`text-fg ${reading}`}>
          <Inlines inlines={block.inlines} />
        </Text>
      );
    case "quote":
      return (
        <View className="border-l-[2px] border-line pl-[10px]">
          <Text className={`text-fg-muted ${reading}`}>
            <Inlines inlines={block.inlines} />
          </Text>
        </View>
      );
    case "list":
      return (
        <View className="gap-[2px]">
          {block.items.map((item, index) => (
            <View
              // oxlint-disable-next-line react/no-array-index-key -- items of one list are parsed in order and never reorder
              key={index}
              className="flex-row gap-[8px]"
              style={{ paddingLeft: item.depth * 16 }}
            >
              {item.checked === undefined ? (
                <Text className={`min-w-[14px] text-fg-muted ${reading}`}>{item.marker}</Text>
              ) : (
                <TaskMark done={item.checked} />
              )}
              <Text
                selectable={!bubble}
                className={`${bubble ? "shrink" : "flex-1"} text-fg ${reading}`}
              >
                <Inlines inlines={item.inlines} />
              </Text>
            </View>
          ))}
        </View>
      );
    case "code":
      return <ChatCodeBlock text={block.text} language={block.language} ground={ground} />;
    case "table":
      return (
        <ScrollView
          horizontal
          accessibilityLabel="Table"
          showsHorizontalScrollIndicator={false}
          // In a bubble as wide as its words, a scroll view that may grow takes all the height.
          className={`grow-0 rounded-[20px] ${ground}`}
          contentContainerClassName="min-w-full"
        >
          <View className="flex-1">
            {[block.header, ...block.rows].map((row, rowIndex) => (
              <View
                // oxlint-disable-next-line react/no-array-index-key -- rows of one table never reorder
                key={rowIndex}
                className={`flex-row gap-[12px] px-[16px] py-[11px] ${rowIndex === 0 ? "" : "border-t-[0.5px] border-line-hair"}`}
              >
                {row.map((cell, cellIndex) => (
                  <Text
                    // oxlint-disable-next-line react/no-array-index-key -- cells of one row never reorder
                    key={cellIndex}
                    className={`w-[104px] grow text-body text-fg ${rowIndex === 0 ? look.strong : ""}`}
                  >
                    <Inlines inlines={cell} />
                  </Text>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    case "rule":
      return <View className="h-[0.5px] bg-line-hair" />;
  }
}

function TaskMark({ done }: { readonly done: boolean }) {
  const { fgOnPrimary } = useThemeColors();
  return (
    <View
      accessible
      accessibilityRole="checkbox"
      accessibilityState={{ checked: done, disabled: true }}
      accessibilityLabel={done ? "Done" : "Not done"}
      className={`mt-[4px] h-[17px] w-[17px] items-center justify-center rounded-[5px] ${done ? "bg-fill-primary" : "border-[1.5px] border-fg-subtle"}`}
    >
      {done && <Icon name="checkmark" size={12} color={fgOnPrimary} />}
    </View>
  );
}

const StableBlock = memo(Block);

/** What an agent or a Bot wrote. `bubble` when it stands in a Bot's bubble, `onSheet` when it stands on a sheet. */
export function ChatMarkdown({
  text,
  streaming = false,
  bubble = false,
  onSheet = false,
}: {
  readonly text: string;
  readonly streaming?: boolean;
  readonly bubble?: boolean;
  readonly onSheet?: boolean;
}) {
  const source = text.replace(/\r\n?/g, "\n");
  const [cached, setCached] = useState(() => ({
    source,
    streaming,
    pieces: updateChatMarkdown(source, streaming),
  }));
  let { pieces } = cached;
  if (source !== cached.source || streaming !== cached.streaming) {
    pieces = updateChatMarkdown(
      source,
      streaming,
      streaming && source.startsWith(cached.source) ? cached.pieces : undefined,
    );
    setCached({ source, streaming, pieces });
  }
  return (
    <View className={bubble ? "gap-[12px]" : "gap-[14px]"}>
      {pieces.flatMap(({ start, blocks }) =>
        blocks.map((block, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- blocks of one piece are read in source order
          <StableBlock key={`${start}.${index}`} block={block} bubble={bubble} onSheet={onSheet} />
        )),
      )}
    </View>
  );
}
