// Bot chat name capsule: pinned-bar Bot home toggle with the model readiness dot.
import type { BotConversationViewState } from "@sigo/bots/headless";
import { Pressable, Text } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { BotAvatar, Icon } from "../ui/index.ts";
import { botChatStyles as styles } from "./bot-chat-styles.ts";
import { BotReadinessStatus } from "./bot-model-fix-card.tsx";

export function BotChatNameCapsule({
  bot,
  readiness,
  expanded,
  onPress,
}: {
  readonly bot: NonNullable<BotConversationViewState["bot"]>;
  readonly readiness: BotConversationViewState["modelReadiness"];
  readonly expanded: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      testID="bot-chat-name-capsule"
      accessibilityRole="button"
      accessibilityLabel={`${bot.name} home`}
      accessibilityState={{ expanded }}
      onPress={onPress}
      style={[
        styles.nameCapsule,
        {
          backgroundColor: colors.surfaceGlass ?? colors.surfaceCard,
          borderColor: colors.lineGlass ?? colors.lineHair,
        },
      ]}
    >
      <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="sm" />
      <Text numberOfLines={1} className="text-body font-semibold text-fg">
        {bot.name}
      </Text>
      {readiness && <BotReadinessStatus readiness={readiness} />}
      <Icon accessible={false} name="chevron-down" size={12} color={colors.fgSubtle} />
    </Pressable>
  );
}
