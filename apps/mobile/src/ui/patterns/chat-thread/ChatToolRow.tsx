// Tool call row at phone size (decisions 0088, 0094, 0098): 40px row with the kind icon, label and one-line summary.
// Status sits on the icon: a spinner while running, `danger` when failed. Thinking and command output expand inline;
// the code surface scrolls sideways instead of wrapping.
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { statusColor } from "../../primitives/status-badge/StatusBadge.tsx";
import type { ChatTool, ChatToolBlock, ChatToolKind, ChatToolLine } from "./chatThreadTypes.ts";

const TOOL_ICONS: Record<ChatToolKind, IconName> = {
  command: "terminal-outline",
  file: "document-text-outline",
  edit: "create-outline",
  search: "search-outline",
  thinking: "time-outline",
  other: "construct-outline",
};

const STATUS_SPOKEN = {
  running: "running",
  done: "done",
  failed: "failed",
  interrupted: "interrupted",
} as const;

/** A short preview keeps the surrounding conversation in view on a phone. */
const BODY_LINES = 3;

export function ChatToolRow({
  tool,
  onOpenDiff,
}: {
  readonly tool: ChatTool;
  readonly onOpenDiff?: ((file: string) => void) | undefined;
}) {
  const colors = useThemeColors();
  const expandable = Boolean(tool.thoughts?.length || tool.block);
  const [expanded, setExpanded] = useState(expandable && tool.defaultExpanded === true);
  const failed = tool.status === "failed";
  const diff = tool.kind === "edit" && onOpenDiff ? tool.block?.open?.file : undefined;
  const counts = tool.counts && `+${tool.counts.added} −${tool.counts.removed}`;
  // The phone row keeps its board's look (IOSChat): the kind icon, a command by itself, and the outcome in the summary.
  const label = tool.command ?? tool.label;
  const summary = (
    tool.command === undefined ? [tool.summary, tool.outcome] : [tool.outcome, tool.summary]
  )
    .filter(Boolean)
    .join(" · ");
  return (
    <View>
      <Pressable
        testID={`chat-thread-tool-${tool.id}`}
        accessibilityRole={diff ? "link" : expandable ? "button" : "text"}
        {...(!diff && expandable && { accessibilityState: { expanded } })}
        accessibilityLabel={[
          label,
          summary,
          counts && `${tool.counts?.added} lines added, ${tool.counts?.removed} removed`,
          tool.status && STATUS_SPOKEN[tool.status],
          diff && "Open in Changes",
        ]
          .filter(Boolean)
          .join(", ")}
        disabled={!diff && !expandable}
        onPress={() => (diff ? onOpenDiff?.(diff) : setExpanded(!expanded))}
        className="h-[40px] flex-row items-center gap-[9px] rounded-lg px-[8px] active:bg-fill-key"
      >
        {!diff && expandable ? (
          <Icon
            name={expanded ? "chevron-down" : "chevron-forward"}
            size={11}
            color={colors.fgSubtle}
          />
        ) : (
          <View className="w-[11px]" />
        )}
        {tool.status === "running" ? (
          <View className="h-[15px] w-[15px] items-center justify-center">
            <ActivityIndicator size="small" color={colors[statusColor("active")]} />
          </View>
        ) : (
          <Icon
            name={TOOL_ICONS[tool.kind]}
            size={15}
            color={failed ? colors.danger : colors.fgMuted}
          />
        )}
        <Text
          numberOfLines={1}
          className={
            tool.kind === "command"
              ? "shrink font-mono text-label text-fg"
              : tool.kind === "thinking"
                ? "flex-1 text-body text-fg-subtle"
                : "text-body text-fg"
          }
        >
          {label}
        </Text>
        {tool.kind !== "thinking" && (
          <Text
            numberOfLines={1}
            className={
              tool.kind === "file" || tool.kind === "edit"
                ? "min-w-0 flex-1 font-mono text-label text-fg-subtle"
                : "min-w-0 flex-1 text-body text-fg-subtle"
            }
          >
            {summary}
          </Text>
        )}
        {tool.counts && (
          <Text className="text-label">
            <Text className="text-fg-diff-added">+{tool.counts.added}</Text>{" "}
            <Text className="text-fg-diff-removed">−{tool.counts.removed}</Text>
          </Text>
        )}
      </Pressable>
      {!diff && expanded && tool.thoughts && (
        <View className="mb-[6px] ml-[36px] mr-[8px] gap-[6px]">
          {tool.thoughts.map((paragraph, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- paragraphs of one finished thought never reorder
            <Text key={index} className="text-body text-fg-muted">
              {paragraph}
            </Text>
          ))}
        </View>
      )}
      {!diff && expanded && tool.block && <ToolBody block={tool.block} failed={failed} />}
    </View>
  );
}

function ToolBody({ block, failed }: { readonly block: ChatToolBlock; readonly failed: boolean }) {
  const [all, setAll] = useState(false);
  const cut = !all && block.lines.length > BODY_LINES;
  const lines = cut ? block.lines.slice(0, BODY_LINES) : block.lines;
  const footer = block.lead || block.rest || cut;
  return (
    <View className="mb-[6px] ml-[28px] mr-[8px] overflow-hidden rounded-[12px] border-[0.5px] border-line-hair bg-fill-faint">
      <ScrollView
        horizontal
        accessibilityLabel={block.label}
        contentContainerClassName="px-[12px] py-[8px]"
      >
        <ToolLines lines={lines} />
      </ScrollView>
      {footer && (
        <View className="flex-row items-center gap-[8px] border-t-[0.5px] border-line-hair px-[12px] py-[6px]">
          <Text className="min-w-0 flex-1 text-label text-fg-subtle">
            {block.lead && <Text className={failed ? "text-danger" : ""}>{block.lead}</Text>}
            {block.rest}
          </Text>
          {cut && (
            <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setAll(true)}>
              <Text className="text-label text-accent underline">
                {block.showAllLabel ?? `Show all ${block.total ?? block.lines.length} lines`}
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

const TONE_CLASS = {
  plain: "text-fg-muted",
  comment: "text-fg-subtle",
  danger: "text-danger",
  match: "text-fg underline",
  caption: "font-sans text-fg-subtle",
  key: "text-fg-muted",
  operator: "text-fg-muted",
  string: "text-fg",
} as const;

function ToolLines({ lines }: { readonly lines: readonly ChatToolLine[] }) {
  return (
    <View>
      {lines.map((line, index) => (
        <Text
          // oxlint-disable-next-line react/no-array-index-key -- a body's lines are a fixed excerpt, so position is identity
          key={index}
          className={`font-mono text-caption ${line.hunk ? "text-fg-subtle" : "text-fg-muted"} ${
            line.sign === "+"
              ? "bg-fill-diff-added"
              : line.sign === "-"
                ? "bg-fill-diff-removed"
                : ""
          }`}
        >
          {line.num !== undefined && (
            <Text className="text-fg-subtle">{line.num.padStart(4)} </Text>
          )}
          {line.sign !== undefined && <Text>{line.sign} </Text>}
          {line.parts.map((part, partIndex) => (
            // oxlint-disable-next-line react/no-array-index-key -- spans of one line never reorder
            <Text key={partIndex} className={TONE_CLASS[part.tone ?? "plain"]}>
              {part.text}
            </Text>
          ))}
        </Text>
      ))}
    </View>
  );
}
