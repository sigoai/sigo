// One conversation entry at phone size (IOSChat board, decisions 0089, 0094, 0102).
import { chatToolGroupSummary } from "@sigo/conversations/headless";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { statusColor } from "../../primitives/status-badge/StatusBadge.tsx";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { ChatSubagentGroup } from "./ChatSubagentGroup.tsx";
import type { ChatEntry } from "./chatThreadTypes.ts";
import { ChatToolRow } from "./ChatToolRow.tsx";
import { ChatUserMessage, type ReadSentImage } from "./ChatUserMessage.tsx";

type Notice = Extract<ChatEntry, { kind: "notice" }>;
type PlanTask = Extract<ChatEntry, { kind: "plan" }>["tasks"][number];

const NOTICE_ICONS: Record<Notice["tone"], IconName> = {
  done: "checkmark-circle-outline",
  failed: "close-circle-outline",
  stopped: "pause-circle-outline",
  hook: "flash-outline",
  blocked: "ban-outline",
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
      : notice.tone === "failed" || notice.tone === "blocked"
        ? colors.danger
        : colors.fgMuted;
  const detail = [notice.command, notice.detail, notice.time].filter(Boolean).join(" · ");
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

/** One task of a plan row (decision 0117): a check when done, a spinner while in progress, a ring until then. */
function PlanTaskRow({ task }: { readonly task: PlanTask }) {
  const colors = useThemeColors();
  const status =
    task.status === "completed" ? ", done" : task.status === "in_progress" ? ", in progress" : "";
  return (
    <View
      accessible
      accessibilityLabel={`${task.text}${status}`}
      className="min-h-[28px] flex-row items-center gap-[9px]"
    >
      <View className="h-[14px] w-[14px] items-center justify-center">
        {task.status === "in_progress" ? (
          <ActivityIndicator size="small" color={colors[statusColor("active")]} />
        ) : (
          <Icon
            name={task.status === "completed" ? "checkmark" : "ellipse-outline"}
            size={13}
            color={task.status === "completed" ? colors.fgSubtle : colors.line}
          />
        )}
      </View>
      <Text
        numberOfLines={1}
        className={
          task.status === "completed"
            ? "flex-1 text-body text-fg-subtle"
            : task.status === "in_progress"
              ? "flex-1 text-body font-medium text-fg"
              : "flex-1 text-body text-fg-muted"
        }
      >
        {task.text}
      </Text>
    </View>
  );
}

export function ChatEntryView({
  entry,
  onResult,
  onOpenDiff,
  readImage,
}: {
  readonly entry: ChatEntry;
  readonly onResult?: ((noticeId: string) => void) | undefined;
  readonly onOpenDiff?: ((path: string) => void) | undefined;
  readonly readImage?: ReadSentImage | undefined;
}) {
  const colors = useThemeColors();
  const [compactionOpen, setCompactionOpen] = useState(false);
  switch (entry.kind) {
    case "separator":
      return <Divider label={entry.time ? `${entry.label} · ${entry.time}` : entry.label} />;
    case "user":
      return <ChatUserMessage text={entry.text} readImage={readImage} />;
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
          {/* What it printed, cut at 8 lines (decision 0150). */}
          {entry.output && (
            <Text numberOfLines={8} className="ml-[24px] font-mono text-label text-fg-subtle">
              {entry.output}
            </Text>
          )}
        </View>
      );
    case "notice":
      return <NoticeRow notice={entry} />;
    case "subagent":
      return <ChatSubagentGroup agent={entry.agent} onResult={onResult} inStream />;
    case "compaction":
      return (
        <View className="gap-[8px]">
          <Divider
            label={[
              "Context compacted",
              entry.tokens && `from ${Math.round(entry.tokens / 1000)}k tokens`,
              entry.time,
            ]
              .filter(Boolean)
              .join(" · ")}
            onPress={() => setCompactionOpen(!compactionOpen)}
          />
          {compactionOpen && <Text className="text-body text-fg-muted">{entry.text}</Text>}
        </View>
      );
    case "tools": {
      const rows = (
        <View className="-mx-[8px]">
          {entry.tools.map((tool) => (
            <ChatToolRow key={tool.id} tool={tool} onOpenDiff={onOpenDiff} />
          ))}
        </View>
      );
      if (!entry.fold) return rows;
      // A run of two or more calls is one line in its place, the same rule as web (decisions 0101, 0150).
      const { label, outcome } = chatToolGroupSummary(entry.tools);
      return <Folded label={outcome ? `${label} ${outcome}` : label}>{rows}</Folded>;
    }
    case "plan":
      return (
        <Folded label={entry.current ? `${entry.label} · ${entry.current}` : entry.label}>
          <View>
            {entry.tasks.map((task) => (
              <PlanTaskRow key={task.key} task={task} />
            ))}
          </View>
        </Folded>
      );
    case "changes": {
      const count = entry.files.length;
      return (
        <Folded
          label={`${count === 1 ? "1 file" : `${count} files`} changed · +${entry.added} −${entry.removed}`}
        >
          <View>
            {entry.files.map((file) => (
              <View key={file.path} className="h-[32px] flex-row items-center gap-[8px] pl-[20px]">
                <Text numberOfLines={1} className="flex-1 font-mono text-label text-fg-muted">
                  {file.path}
                </Text>
                <Text className="font-mono text-label">
                  <Text className="text-fg-diff-added">{`+${file.added}`}</Text>{" "}
                  <Text className="text-fg-diff-removed">{`−${file.removed}`}</Text>
                </Text>
              </View>
            ))}
          </View>
        </Folded>
      );
    }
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
