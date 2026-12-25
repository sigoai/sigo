// How much of the agent's own limits is used, as the agent reported it (ChatLimits board, phone). A number stands
// here only while it is true.
import { limitUpdatedNote, limitWindowNote } from "@sigo/conversations/client";
import type { ChatLimits, ChatLimitWindow } from "@sigo/daemon-protocol";
import { Text, View } from "react-native";

import { useChatLook } from "./useChatLook.ts";

export function ChatLimitsCard({
  limits,
  agentName,
  now,
}: {
  readonly limits: ChatLimits;
  readonly agentName: string;
  /** The time on the agent's computer. */
  readonly now: number;
}) {
  const { radius, strong } = useChatLook();
  return (
    <View
      testID="chat-limits"
      accessibilityLabel="Limits"
      className={`gap-[16px] bg-fill-regular px-[18px] pb-[16px] pt-[14px] ${radius}`}
    >
      <View className="flex-row items-baseline gap-[10px]">
        <Text accessibilityRole="header" className={`flex-1 text-title text-fg ${strong}`}>
          Limits
        </Text>
        <Text className="text-body text-fg-muted">{limitUpdatedNote(limits, now)}</Text>
      </View>
      {limits.groups.map((group) => (
        <View key={group.name} className="gap-[14px]">
          {group.name !== "" && <Text className="text-body text-fg-muted">{group.name}</Text>}
          {group.windows.map((window) => (
            <Window key={window.name} window={window} now={now} />
          ))}
        </View>
      ))}
      {limits.fromAnother && (
        <Text className="text-body text-fg-muted">
          {`This ${agentName} was started outside Sigo, so it does not report its limits here.`}
        </Text>
      )}
    </View>
  );
}

function Window({ window, now }: { readonly window: ChatLimitWindow; readonly now: number }) {
  const { name, usedPercent, paidCredits } = window;
  const usedUp = (usedPercent ?? 0) >= 100 && !paidCredits;
  return (
    <View accessible className="gap-[7px]">
      <View className="flex-row items-baseline gap-[8px]">
        <Text className="flex-1 text-title text-fg">
          {name}
          <Text className="text-body text-fg-muted">{`  ${limitWindowNote(window, now)}`}</Text>
        </Text>
        {usedPercent !== undefined && (
          <Text className="text-title tabular-nums text-fg">{`${usedPercent}%`}</Text>
        )}
      </View>
      <View className="h-[6px] overflow-hidden rounded-full bg-fill-strong">
        <View
          className={`h-full rounded-full ${usedUp ? "bg-danger" : "bg-fg-muted"}`}
          style={{ width: `${Math.min(100, usedPercent ?? 0)}%` }}
        />
      </View>
    </View>
  );
}
