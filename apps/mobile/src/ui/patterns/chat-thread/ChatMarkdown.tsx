// Agent prose at phone size (decision 0094): body 16pt, headings 17pt; code blocks and tables scroll sideways instead
// of wrapping.
import { ScrollView, Text, View } from "react-native";

import { parseChatMarkdown, type ChatBlock, type ChatInline } from "./chatMarkdown.ts";

const INLINE_CLASS: Record<Exclude<ChatInline["kind"], "text">, string> = {
  code: "rounded-sm bg-fill-key font-mono text-keycap text-accent",
  bold: "font-semibold",
  em: "italic",
  link: "text-accent",
};

function Inlines({ inlines }: { readonly inlines: readonly ChatInline[] }) {
  return inlines.map((inline, index) =>
    inline.kind === "text" ? (
      inline.text
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- inlines of one block are parsed in order and never reorder
      <Text key={index} className={INLINE_CLASS[inline.kind]}>
        {inline.text}
      </Text>
    ),
  );
}

function Block({ block }: { readonly block: ChatBlock }) {
  switch (block.kind) {
    case "heading":
      return (
        <Text accessibilityRole="header" className="text-title font-semibold text-fg">
          <Inlines inlines={block.inlines} />
        </Text>
      );
    case "paragraph":
      return (
        <Text className="text-callout leading-[23px] text-fg">
          <Inlines inlines={block.inlines} />
        </Text>
      );
    case "quote":
      return (
        <View className="border-l-[2px] border-line pl-[10px]">
          <Text className="text-callout leading-[23px] text-fg-muted">
            <Inlines inlines={block.inlines} />
          </Text>
        </View>
      );
    case "list":
      return (
        <View className="gap-[4px]">
          {block.items.map((item, index) => (
            <View
              // oxlint-disable-next-line react/no-array-index-key -- items of one list are parsed in order and never reorder
              key={index}
              className="flex-row gap-[8px]"
              style={{ paddingLeft: item.depth * 16 }}
            >
              <Text className="min-w-[14px] text-callout leading-[23px] text-fg-muted">
                {item.marker}
              </Text>
              <Text className="flex-1 text-callout leading-[23px] text-fg">
                <Inlines inlines={item.inlines} />
              </Text>
            </View>
          ))}
        </View>
      );
    case "code":
      return (
        <View className="overflow-hidden rounded-[12px] border-[0.5px] border-line-hair bg-fill-faint">
          <ScrollView
            horizontal
            accessibilityLabel="Code"
            contentContainerClassName="px-[12px] py-[8px]"
          >
            <Text className="font-mono text-label text-fg">{block.text}</Text>
          </ScrollView>
        </View>
      );
    case "table":
      return (
        <ScrollView
          horizontal
          accessibilityLabel="Table"
          className="rounded-[10px] border-[0.5px] border-line-hair"
        >
          <View>
            {[block.header, ...block.rows].map((row, rowIndex) => (
              <View
                // oxlint-disable-next-line react/no-array-index-key -- rows of one table never reorder
                key={rowIndex}
                className={
                  rowIndex === 0
                    ? "flex-row bg-fill-faint"
                    : "flex-row border-t-[0.5px] border-line-hair"
                }
              >
                {row.map((cell, cellIndex) => (
                  <Text
                    // oxlint-disable-next-line react/no-array-index-key -- cells of one row never reorder
                    key={cellIndex}
                    className={
                      rowIndex === 0
                        ? "min-w-[96px] px-[12px] py-[6px] text-keycap font-semibold text-fg"
                        : "min-w-[96px] px-[12px] py-[6px] text-keycap text-fg-muted"
                    }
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

export function ChatMarkdown({ text }: { readonly text: string }) {
  return (
    <View className="gap-[10px]">
      {parseChatMarkdown(text).map((block, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- a message's blocks are parsed in order; streaming only appends
        <Block key={index} block={block} />
      ))}
    </View>
  );
}
