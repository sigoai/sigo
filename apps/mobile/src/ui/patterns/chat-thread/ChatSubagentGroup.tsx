// A subagent at phone size (decisions 0089, 0094): one card with its type, task and status dot, then its meta line and,
// while collapsed, its latest action or a background finish that points down to the result notice. Opened, it shows
// up to three nested tools, "N more tools" and the report.
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { statusColor } from "../../primitives/status-badge/StatusBadge.tsx";
import type { ChatSubagent, ChatSubagentStatus } from "./chatThreadTypes.ts";

const NESTED_SHOWN = 3;

const STATUS_TEXT: Record<ChatSubagentStatus, string> = {
  running: "running",
  done: "done",
  failed: "failed",
  interrupted: "interrupted",
};

function Dot({ status, small }: { readonly status: ChatSubagentStatus; readonly small?: boolean }) {
  const colors = useThemeColors();
  const color =
    status === "failed"
      ? colors.danger
      : colors[statusColor(status === "running" ? "active" : status === "done" ? "done" : "idle")];
  return (
    <View
      className={small ? "h-[5px] w-[5px] rounded-full" : "h-[7px] w-[7px] rounded-full"}
      style={{ backgroundColor: color }}
    />
  );
}

export function ChatSubagentGroup({
  agent,
  onResult,
  inStream = false,
}: {
  readonly agent: ChatSubagent;
  readonly inStream?: boolean;
  /** "Result below": scroll to the notice holding a background subagent's result. */
  readonly onResult?: ((noticeId: string) => void) | undefined;
}) {
  const colors = useThemeColors();
  const [expanded, setExpanded] = useState(agent.defaultExpanded === true);
  const [allTools, setAllTools] = useState(false);
  const tools = allTools ? agent.tools : agent.tools.slice(0, NESTED_SHOWN);
  const hidden = agent.tools.length - tools.length;
  const name = `${agent.background ? "Background subagent" : "Subagent"} ${agent.type}, ${STATUS_TEXT[agent.status]}`;
  const finished = agent.finished;
  const compact = inStream && agent.background && agent.status === "running" && !expanded;
  return (
    <View
      accessibilityLabel={name}
      className={compact ? "" : "rounded-[14px] bg-fill-faint pb-[8px] pt-[4px]"}
    >
      <Pressable
        testID={`chat-thread-subagent-${agent.type}`}
        accessibilityRole="button"
        accessibilityLabel={`${agent.type}, ${agent.task}`}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        className="h-[40px] flex-row items-center gap-[9px] px-[12px]"
      >
        <Icon name="people-outline" size={15} color={colors.fgMuted} />
        <Text className="text-body font-semibold text-fg">
          {compact ? "Started in background" : agent.type}
        </Text>
        <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-subtle">
          {compact ? `${agent.type} · ${agent.task}` : agent.task}
        </Text>
        <Dot status={agent.status} />
      </Pressable>
      {!compact && (
        <Text className="pl-[36px] pr-[12px] text-label text-fg-subtle">{agent.meta}</Text>
      )}
      {!compact && !expanded && agent.activity && (
        <Text
          numberOfLines={1}
          className="pl-[36px] pr-[12px] font-mono text-caption text-fg-subtle"
        >
          {agent.activity.verb} {agent.activity.subject}
        </Text>
      )}
      {!expanded && finished && (
        <Pressable
          accessibilityRole="link"
          disabled={!onResult}
          onPress={() => onResult?.(finished.notice)}
          className="pl-[36px] pr-[12px]"
        >
          <Text className="text-label text-accent underline">
            {finished.time ? `Finished at ${finished.time} · Result below` : "Result below"}
          </Text>
        </Pressable>
      )}
      {expanded && (
        <View className="gap-[2px] pl-[36px] pr-[12px] pt-[4px]">
          {tools.map((tool) => (
            <View key={tool.id} className="min-h-[24px] flex-row items-center gap-[8px]">
              <Dot status={tool.status} small />
              <Text
                numberOfLines={1}
                className={
                  tool.command === undefined
                    ? "shrink text-label text-fg"
                    : "shrink font-mono text-caption text-fg"
                }
              >
                {/* The phone row names a command by itself, as its board draws it (IOSChat) */}
                {tool.command ?? tool.label}
              </Text>
              <Text numberOfLines={1} className="min-w-0 flex-1 text-label text-fg-subtle">
                {tool.summary}
              </Text>
            </View>
          ))}
          {hidden > 0 && (
            <Pressable
              accessibilityRole="button"
              onPress={() => setAllTools(true)}
              className="min-h-[24px] justify-center"
            >
              <Text className="text-label text-accent underline">{`${hidden} more tools`}</Text>
            </Pressable>
          )}
          {agent.result && (
            <View className="gap-[2px] pt-[6px]">
              <Text className="text-label font-semibold text-fg-muted">Result</Text>
              <Text className="text-keycap text-fg-muted">{agent.result}</Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}
