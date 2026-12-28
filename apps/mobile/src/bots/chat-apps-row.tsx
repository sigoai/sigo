import type { ReactNode } from "react";
import { Pressable, Text } from "react-native";

import { useNetworkReconnect } from "../app-signals.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, Sheet, useSheet } from "../ui/index.ts";
import { ChatAppsPage } from "./chat-apps-sheet.tsx";
import { ConnectorsRow, type ConnectorsTarget } from "./connectors/connectors-sheet.tsx";

export function BotServices({
  onTryAgain,
  ...target
}: ConnectorsTarget & { readonly onTryAgain: () => void; readonly modelSettings?: ReactNode }) {
  return (
    <>
      <ConnectorsRow {...target} />
      <ChatAppsRow {...target} onTryAgain={onTryAgain} />
    </>
  );
}

function ChatAppsRow({
  service,
  environmentId,
  bot,
  computerName,
  online,
  onTryAgain,
  modelSettings,
}: {
  readonly modelSettings?: ReactNode;
  readonly service: URL;
  readonly environmentId: string;
  readonly bot: { readonly id: string; readonly name: string };
  readonly computerName: string;
  readonly online: boolean;
  readonly onTryAgain: () => void;
}) {
  const colors = useThemeColors();
  const sheet = useSheet();
  const phoneOnline = useNetworkReconnect().online;
  const relay = relayConnectionFor(service, environmentId);
  return (
    <>
      <Pressable
        testID="bot-chat-apps"
        accessibilityRole="button"
        className="min-h-[52px] flex-row items-center gap-2 rounded-card bg-surface-card px-3.5"
        onPress={() => void sheet.present()}
      >
        <Text className="flex-1 text-body text-fg">Chat apps</Text>
        <Icon accessible={false} name="chevron-forward" size={14} color={colors.fgSubtle} />
      </Pressable>
      <Sheet controller={sheet} testID="chat-apps-sheet">
        <ChatAppsPage
          modelSettings={modelSettings}
          environmentKey={relay.id}
          rpc={relay.rpc}
          bot={bot}
          computerName={computerName}
          offline={!online || !phoneOnline}
          onTryAgain={onTryAgain}
          onClose={() => sheet.cancel()}
        />
      </Sheet>
    </>
  );
}
