// Agent prose at phone size (decision 0094): body 16pt, headings 17pt; code blocks and tables scroll sideways instead
// of wrapping.
import { completeStreamingMarkdown } from "@sigo/streaming-render";
import { memo, useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { openLink } from "../../../platform/open-link.ts";
import { parseBotMarkdownBlocks } from "./botMarkdown.ts";
import { ChatCodeBlock } from "./ChatCodeBlock.tsx";
import { parseChatMarkdown, type ChatBlock, type ChatInline } from "./chatMarkdown.ts";

const INLINE_CLASS: Record<Exclude<ChatInline["kind"], "text">, string> = {
  code: "rounded-sm bg-fill-key font-mono text-keycap text-accent",
  bold: "font-semibold",
  em: "italic",
  link: "text-accent underline",
};

function Inlines({ inlines }: { readonly inlines: readonly ChatInline[] }) {
  return inlines.map((inline, index) =>
    inline.kind === "text" ? (
      inline.text
    ) : (
      <Text
        // oxlint-disable-next-line react/no-array-index-key -- inlines of one block are parsed in source order
        key={index}
        className={[
          INLINE_CLASS[inline.kind],
          inline.bold && "font-semibold",
          inline.italic && "italic",
        ]
          .filter(Boolean)
          .join(" ")}
        {...(inline.href && {
          accessibilityRole: "link",
          onPress: () => void openLink(inline.href ?? ""),
        })}
      >
        {inline.text}
      </Text>
    ),
  );
}

function Block({ block, bot = false }: { readonly block: ChatBlock; readonly bot?: boolean }) {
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
      if (!bot) return <ChatCodeBlock text={block.text} language={block.language} />;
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
      if (bot) return <BotMarkdownTable block={block} />;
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

function BotMarkdownTable({ block }: { readonly block: Extract<ChatBlock, { kind: "table" }> }) {
  return (
    <ScrollView
      horizontal
      accessibilityLabel="Table"
      className="rounded-[10px] border-[0.5px] border-line-hair"
    >
      <View className="flex-row">
        {block.header.map((header, column) => (
          // oxlint-disable-next-line react/no-array-index-key -- cells keep their column position as rows arrive
          <View key={column} className="min-w-[96px]">
            <Text
              style={{ textAlign: block.align?.[column] ?? "left" }}
              className="bg-fill-faint px-[12px] py-[6px] text-keycap font-semibold text-fg"
            >
              <Inlines inlines={header} />
            </Text>
            {block.rows.map((row, index) => (
              <Text
                // oxlint-disable-next-line react/no-array-index-key -- streamed rows append in source order
                key={index}
                style={{ textAlign: block.align?.[column] ?? "left" }}
                className="border-t-[0.5px] border-line-hair px-[12px] py-[6px] text-keycap text-fg-muted"
              >
                <Inlines inlines={row[column] ?? []} />
              </Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function updateBotMarkdown(
  source: string,
  streaming: boolean,
  previous?: ReturnType<typeof parseBotMarkdownBlocks>,
) {
  // Leave room for lookahead, such as a table header followed by an arriving divider.
  // A definition can resolve references in any earlier block, even inside a list or quote.
  const hasDefinitions = source.includes("]:");
  const stable = hasDefinitions ? [] : (previous?.slice(0, -2) ?? []);
  const offset = hasDefinitions ? 0 : (previous?.at(-2)?.start ?? 0);
  const tail = source.slice(offset);
  const blocks = parseBotMarkdownBlocks(streaming ? completeStreamingMarkdown(tail) : tail);
  return [
    ...stable,
    ...blocks.map((block, index) => {
      const start = offset + block.start;
      const old = previous?.[stable.length + index];
      return old &&
        old.start === start &&
        old.source === block.source &&
        (!hasDefinitions || JSON.stringify(old.block) === JSON.stringify(block.block))
        ? old
        : { block: block.block, source: block.source, start };
    }),
  ];
}

export function BotMarkdown({
  text,
  streaming = false,
}: {
  readonly text: string;
  readonly streaming?: boolean;
}) {
  const source = text.replace(/\r\n?/g, "\n");
  const [cached, setCached] = useState(() => ({
    source,
    streaming,
    blocks: updateBotMarkdown(source, streaming),
  }));
  let { blocks } = cached;
  if (source !== cached.source || streaming !== cached.streaming) {
    blocks = updateBotMarkdown(
      source,
      streaming,
      streaming && source.startsWith(cached.source) ? cached.blocks : undefined,
    );
    setCached({ source, streaming, blocks });
  }
  return (
    <View className="gap-[10px]">
      {blocks.map(({ block, start }) => (
        <BotMarkdownBlock key={start} block={block} />
      ))}
    </View>
  );
}

// Stable parsed blocks can skip streamed renders across the dynamic block mapping.
const BotMarkdownBlock = memo(function BotMarkdownBlock({ block }: { readonly block: ChatBlock }) {
  return <Block block={block} bot />;
});
