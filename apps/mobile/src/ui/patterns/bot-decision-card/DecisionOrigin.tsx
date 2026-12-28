import type { BotDecisionCardView } from "@sigo/bots/contract";
import { Pressable, Text } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

export interface DecisionOriginProps {
  readonly origin: BotDecisionCardView["origin"];
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  readonly testID?: string;
}

export function DecisionOrigin({ origin, onOpenOutside, testID }: DecisionOriginProps) {
  const colors = useThemeColors();
  if (!origin) return null;
  const label = `Asked by \u2068${origin.speaker}\u2069 in \u2068${origin.sourceLabel}\u2069`;
  if (!onOpenOutside) return <Text className="text-callout text-fg-muted">{label}</Text>;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      className="flex-row items-center gap-1"
      onPress={() => onOpenOutside(origin.conversationId)}
    >
      <Text className="shrink text-callout text-fg-muted">{label}</Text>
      <Icon accessible={false} color={colors.fgSubtle} name="chevron-forward" size={14} />
    </Pressable>
  );
}
