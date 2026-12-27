// Bot chat overlays: Bot home as a column or sheet, and the Live Preview.
import type { ComponentProps } from "react";
import { View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { botChatStyles as styles } from "./bot-chat-styles.ts";
import { BotHomeContent, BotHomeSheet, type BotHomePanelProps } from "./bot-home-sheet.tsx";
import { LivePreviewModal } from "./live-preview-sheet.tsx";

export interface BotChatHomeProps extends BotHomePanelProps {
  readonly tablet: boolean;
  readonly tabletOpen: boolean;
  readonly controller: ComponentProps<typeof BotHomeSheet>["controller"];
}

function BotHome({ tablet, tabletOpen, controller, ...content }: BotChatHomeProps) {
  const colors = useThemeColors();
  if (tablet) {
    if (!tabletOpen) return null;
    return (
      <View
        testID="ipad-bot-home-column"
        style={[
          styles.tabletHomeColumn,
          {
            borderLeftColor: colors.lineHair,
            backgroundColor: colors.surfaceSidebar ?? colors.surfaceCanvas,
          },
        ]}
      >
        <BotHomeContent {...content} />
      </View>
    );
  }
  return <BotHomeSheet {...content} controller={controller} />;
}

export function BotChatOverlays({
  home,
  preview,
}: {
  readonly home: BotChatHomeProps | null;
  readonly preview: ComponentProps<typeof LivePreviewModal>;
}) {
  return (
    <>
      {home && <BotHome {...home} />}
      <LivePreviewModal {...preview} />
    </>
  );
}
