import {
  chatBackgroundStatus,
  shortDuration,
  useChatBackground,
  type ChatBackgroundItem,
  type ChatEntry,
} from "@sigo/conversations/headless";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { statusColor } from "../../primitives/status-badge/StatusBadge.tsx";
import { ChatSubagentGroup } from "./ChatSubagentGroup.tsx";
import { ChatToolRow } from "./ChatToolRow.tsx";

const FOLD_AT = 3;

export function ChatBackgroundStrip({
  entries,
  hidden = false,
}: {
  readonly entries: readonly ChatEntry[];
  readonly hidden?: boolean;
}) {
  const { items, dismiss } = useChatBackground(entries);
  const running = items.filter((item) => chatBackgroundStatus(item) === "running").length;
  const [open, setOpen] = useState(false);
  const colors = useThemeColors();

  if (hidden || items.length === 0) return null;
  const foldable = running >= FOLD_AT;
  const visible =
    foldable && !open ? items.filter((item) => chatBackgroundStatus(item) === "failed") : items;
  return (
    <View
      className="mx-[12px] px-[12px]"
      accessibilityLabel="Background work"
      testID="chat-background"
    >
      {foldable && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          className="min-h-[44px] flex-row items-center gap-[8px]"
        >
          <ActivityMark />
          <Text numberOfLines={1} className="min-w-0 flex-1 text-body font-medium text-fg">
            {`${running} running in the background`}
          </Text>
          <Icon name={open ? "chevron-down" : "chevron-up"} color={colors.fgMuted} size={14} />
        </Pressable>
      )}
      {visible.length > 0 && (
        <ScrollView
          className="max-h-[176px]"
          keyboardShouldPersistTaps="always"
          nestedScrollEnabled
        >
          {visible.map((item, index) => (
            <View
              key={item.id}
              className={index > 0 || foldable ? "border-t-[0.5px] border-line-hair" : ""}
            >
              <BackgroundRow item={item} dismiss={() => dismiss(item.id)} />
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

function ActivityMark() {
  const colors = useThemeColors();
  return (
    <View
      className="h-[6px] w-[6px] rounded-full"
      style={{ backgroundColor: colors[statusColor("active")] }}
    />
  );
}

function BackgroundRow({
  item,
  dismiss,
}: {
  readonly item: ChatBackgroundItem;
  readonly dismiss: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const colors = useThemeColors();
  const status = chatBackgroundStatus(item);
  const agent = "agent" in item ? item.agent : undefined;
  const tool = "tool" in item ? item.tool : undefined;
  const durationMs = agent?.durationMs ?? tool?.backgroundTask?.durationMs;
  const time = durationMs === undefined ? "" : shortDuration(durationMs);
  const toolCount = agent ? (agent.toolCount ?? agent.tools.length) : undefined;
  const facts = [
    status === "done"
      ? "Finished"
      : status === "failed"
        ? "Failed"
        : status === "interrupted"
          ? "Stopped"
          : "",
    status === "running" && toolCount !== undefined
      ? `${toolCount} ${toolCount === 1 ? "tool" : "tools"}`
      : "",
    time,
  ]
    .filter(Boolean)
    .join(" · ");
  const latest = agent?.activity
    ? `${agent.activity.verb} ${agent.activity.subject}`
    : (tool?.backgroundTask?.latest ?? agent?.result?.split("\n")[0] ?? tool?.label);
  const name = agent?.type ?? (tool?.kind === "command" ? "Command" : tool?.label);
  const description = agent?.task ?? tool?.backgroundTask?.description;
  const canExpand = Boolean(agent || tool?.block);
  return (
    <>
      <View className="flex-row items-center">
        <Pressable
          accessibilityRole={canExpand ? "button" : "text"}
          {...(canExpand && { accessibilityState: { expanded } })}
          disabled={!canExpand}
          onPress={() => setExpanded(!expanded)}
          className="min-h-[52px] min-w-0 flex-1 justify-center gap-[2px] py-[6px]"
        >
          <View className="flex-row items-center gap-[6px]">
            <Icon
              name={agent ? "people-outline" : "terminal-outline"}
              size={13}
              color={colors.fgMuted}
            />
            <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg">
              <Text className="font-medium">{name}</Text>
              {description ? `  ${description}` : ""}
            </Text>
            <Text
              className={`text-caption ${status === "failed" ? "text-danger" : "text-fg-subtle"}`}
            >
              {facts}
            </Text>
            {status === "running" && <ActivityMark />}
            {canExpand && (
              <Icon
                name={expanded ? "chevron-down" : "chevron-forward"}
                size={12}
                color={colors.fgMuted}
              />
            )}
          </View>
          {latest && (
            <Text numberOfLines={1} className="pl-[19px] font-mono text-caption text-fg-subtle">
              {latest}
            </Text>
          )}
        </Pressable>
        {status === "failed" && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Dismiss ${name}`}
            onPress={dismiss}
            className="h-[44px] w-[44px] items-center justify-center"
          >
            <Icon name="close" size={16} color={colors.fgMuted} />
          </Pressable>
        )}
      </View>
      {expanded &&
        (agent ? (
          <ChatSubagentGroup agent={{ ...agent, defaultExpanded: true }} />
        ) : (
          tool && <ChatToolRow tool={{ ...tool, defaultExpanded: true }} />
        ))}
    </>
  );
}
