// What other people asked a Bot in chat apps (decision 0219), as a page of `Knowledge` (decision 0225).
import { formatBotRelativeTime, type OutsideConversation } from "@sigo/bots/contract";
import { useOutsideList, type BotActionTarget } from "@sigo/bots/headless";
import { Text, View } from "react-native";

import { SettingsGroup, SettingsRow, StatusDot } from "../ui/index.ts";
import { HomeText } from "./bot-home-parts.tsx";

interface OutsideListProps {
  readonly botName: string;
  readonly conversations: readonly OutsideConversation[];
  readonly offline: boolean;
  readonly now: number;
  readonly onOpen: (id: string) => void;
}

/** Reads the list again, because the page of the Bot is told of its own conversation only. */
export function LiveOutsideList({
  target,
  botId,
  ...props
}: OutsideListProps & { readonly target: BotActionTarget; readonly botId: string }) {
  const conversations = useOutsideList(target, botId, props.conversations, props.offline, true);
  return <BotOutsideList {...props} conversations={conversations} />;
}

export function BotOutsideList({ botName, conversations, offline, now, onOpen }: OutsideListProps) {
  const rows = conversations.toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
  return (
    <View testID="bot-outside-list" className="gap-3">
      {offline && (
        <HomeText>Computer offline. These are the conversations this phone has.</HomeText>
      )}
      {rows.length === 0 && (
        <HomeText>{`What people ask ${botName} in a chat app shows up here.`}</HomeText>
      )}
      {rows.length > 0 && (
        <SettingsGroup onSheet>
          {rows.map(({ id, title, sourceLabel, ended, lastActivityAt, working }) => (
            <SettingsRow
              key={id}
              accessibilityRole="button"
              onPress={() => onOpen(id)}
              label={
                <Text
                  className={offline ? "text-title text-fg-muted" : "text-title text-fg"}
                  numberOfLines={1}
                >
                  {title}
                </Text>
              }
              sub={
                <Text className="text-body text-fg-muted" numberOfLines={1}>
                  {`${ended ? "Ended \u00b7 " : ""}${sourceLabel}`}
                </Text>
              }
              value={
                working && !offline && !ended ? (
                  <View accessibilityLabel="Working">
                    <StatusDot status="active" />
                  </View>
                ) : (
                  formatBotRelativeTime(lastActivityAt, now)
                )
              }
            />
          ))}
        </SettingsGroup>
      )}
    </View>
  );
}
