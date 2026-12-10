// One conversation entry at phone size (IOSChat board, decisions 0089, 0094, 0102).
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { statusColor } from "../../primitives/status-badge/StatusBadge.tsx";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { ChatSubagentGroup } from "./ChatSubagentGroup.tsx";
import type { ChatEntry } from "./chatThreadTypes.ts";
import { ChatToolRow } from "./ChatToolRow.tsx";

type Notice = Extract<ChatEntry, { kind: "notice" }>;

const NOTICE_ICONS: Record<Notice["tone"], IconName> = {
  done: "checkmark-circle-outline",
  failed: "close-circle-outline",
  stopped: "pause-circle-outline",
};

function Divider({ label, onPress }: { readonly label: string; readonly onPress?: () => void }) {
  const line = (
    <View
      accessibilityRole="text"
      accessibilityLabel={label}
      className="flex-row items-center gap-[10px]"
    >
      <View className="h-[0.5px] flex-1 bg-line-hair" />
      <Text className="text-caption text-fg-subtle">{label}</Text>
      <View className="h-[0.5px] flex-1 bg-line-hair" />
    </View>
  );
  if (!onPress) return line;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} className="min-h-[32px] justify-center">
      {line}
    </Pressable>
  );
}

function NoticeRow({ notice }: { readonly notice: Notice }) {
  const colors = useThemeColors();
  const color =
    notice.tone === "done"
      ? colors[statusColor("done")]
      : notice.tone === "failed"
        ? colors.danger
        : colors.fgMuted;
  const detail = [notice.detail, notice.time].filter(Boolean).join(" · ");
  return (
    <View accessibilityLabel={notice.text} className="gap-[4px]">
      <View className="flex-row items-center gap-[9px]">
        <Icon name={NOTICE_ICONS[notice.tone]} size={15} color={color} />
        <Text className="text-keycap text-fg">{notice.text}</Text>
        {detail !== "" && (
          <Text numberOfLines={1} className="min-w-0 flex-1 text-keycap text-fg-subtle">
            {detail}
          </Text>
        )}
      </View>
      {notice.preview && (
        <Text numberOfLines={2} className="ml-[24px] text-keycap text-fg-muted">
          {notice.preview}
        </Text>
      )}
    </View>
  );
}

function Folded({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-[14px]">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="-mx-[8px] h-[40px] flex-row items-center gap-[9px] rounded-lg px-[8px] active:bg-fill-key"
      >
        <Icon name={open ? "chevron-down" : "chevron-forward"} size={11} color={colors.fgSubtle} />
        <Text className="text-body text-fg-subtle">{label}</Text>
      </Pressable>
      {open && children}
    </View>
  );
}

export function ChatEntryView({
  entry,
  onResult,
}: {
  readonly entry: ChatEntry;
  readonly onResult?: ((noticeId: string) => void) | undefined;
}) {
  const colors = useThemeColors();
  const [compactionOpen, setCompactionOpen] = useState(false);
  switch (entry.kind) {
    case "separator":
      return <Divider label={entry.time ? `${entry.label} · ${entry.time}` : entry.label} />;
    case "user":
      return (
        <View className="max-w-[80%] self-end rounded-[18px] bg-surface-card-plain px-[14px] py-[9px]">
          <Text selectable className="text-callout leading-[22px] text-fg">
            {entry.text}
          </Text>
        </View>
      );
    case "agent":
      return (
        <Text className="text-callout leading-[23px] text-fg">
          {entry.spans.map((span, index) =>
            typeof span === "string" ? (
              span
            ) : (
              <Text
                // oxlint-disable-next-line react/no-array-index-key -- spans are appended by block, so order is identity
                key={index}
                className="rounded-sm bg-fill-key font-mono text-keycap text-accent"
              >
                {span.code}
              </Text>
            ),
          )}
        </Text>
      );
    case "markdown":
      return <ChatMarkdown text={entry.text} />;
    case "command":
      return (
        <View className="gap-[2px]">
          <View className="flex-row items-center gap-[9px]">
            <Icon name="terminal-outline" size={15} color={colors.fgMuted} />
            <Text numberOfLines={1} className="shrink font-mono text-label text-fg">
              {entry.command}
            </Text>
          </View>
          {entry.output && (
            <Text numberOfLines={1} className="ml-[24px] text-label text-fg-subtle">
              {entry.output}
            </Text>
          )}
        </View>
      );
    case "notice":
      return <NoticeRow notice={entry} />;
    case "subagent":
      return <ChatSubagentGroup agent={entry.agent} onResult={onResult} />;
    case "work":
      return (
        <Folded label={entry.label}>
          {entry.entries.map((inner) => (
            <ChatEntryView key={inner.id} entry={inner} onResult={onResult} />
          ))}
        </Folded>
      );
    case "compaction":
      return (
        <View className="gap-[8px]">
          <Divider
            label={entry.time ? `Context compacted · ${entry.time}` : "Context compacted"}
            onPress={() => setCompactionOpen(!compactionOpen)}
          />
          {compactionOpen && <Text className="text-body text-fg-muted">{entry.text}</Text>}
        </View>
      );
    case "tools":
      return (
        <View className="-mx-[8px]">
          {entry.tools.map((tool) => (
            <ChatToolRow key={tool.id} tool={tool} />
          ))}
        </View>
      );
    case "checklist":
      return (
        <View className="gap-[6px]">
          <Text className="text-callout text-fg">{entry.title}</Text>
          {entry.items.map((item) => (
            <View key={item.id} className="flex-row items-center gap-[8px]">
              <View
                className="h-[7px] w-[7px] rounded-full"
                style={{ backgroundColor: colors[statusColor("done")] }}
              />
              <Text className="w-[76px] font-mono text-label text-fg-muted">{item.id}</Text>
              <Text className="text-body text-fg-muted">{item.label}</Text>
            </View>
          ))}
        </View>
      );
  }
}
