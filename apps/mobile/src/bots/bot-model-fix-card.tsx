import type { BotModelReadiness } from "@sigo/bots/contract";
import type { CliSubscriptionKind } from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  botComputerName,
  readinessFixCopy,
  readinessLabel,
  readinessTone,
} from "@sigo/model-access/headless";
import { Pressable, Text, View } from "react-native";

import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon, useCopy } from "../ui/index.ts";

/** Model readiness after the Bot's name in the top bar (IOSBotChat `model`, decision 0122). */
export function BotReadinessStatus({ readiness }: { readonly readiness: BotModelReadiness }) {
  if (readiness.state === "ready") return null;
  return (
    <View
      accessibilityRole="text"
      testID="bot-chat-readiness"
      className="flex-row items-center gap-1.5"
    >
      <View
        className={`size-2 rounded-full ${READINESS_DOT_CLASSES[readinessTone(readiness.state)]}`}
      />
      <Text className="text-caption font-medium text-fg-muted">{readinessLabel(readiness)}</Text>
    </View>
  );
}

/**
 * Fix card above the input while the Bot model is not `Ready` (IOSBotChat
 * `model=noModel / notFound / signIn / limitReached / keyRejected`, decision 0122).
 */
export function BotModelFixCard({
  botName,
  runtime,
  readiness,
  onOpenModelSettings,
  onSignIn,
  signingIn,
}: {
  readonly botName: string;
  readonly runtime: "local" | "cloud";
  readonly readiness: BotModelReadiness;
  readonly onOpenModelSettings: () => void;
  /** Opens a terminal on the Bot's computer running the coding plan's own login command. */
  readonly onSignIn: (codingPlan: CliSubscriptionKind) => void;
  /** A sign-in terminal is being opened; a second tap would open another. */
  readonly signingIn: boolean;
}) {
  const colors = useThemeColors();
  const clipboard = useCopy();
  const copy = readinessFixCopy(readiness, {
    botName,
    computerName: botComputerName(runtime),
    compact: true,
  });
  if (!copy) return null;
  const fix = readiness.fix;
  const command = copy.command;
  const copyStatus =
    command === undefined
      ? undefined
      : clipboard.isCopied(command)
        ? copy.copiedNotice
        : clipboard.error === command
          ? "Could not copy the command. Select it and copy it yourself."
          : undefined;

  return (
    <View
      testID="bot-chat-model-fix"
      accessibilityLabel={copy.title}
      className="gap-3 rounded-card bg-surface-card p-4"
    >
      <View className="gap-1">
        <Text className="text-body font-semibold text-fg">{copy.title}</Text>
        <Text className="text-label text-fg-muted">{copy.body}</Text>
      </View>
      {command !== undefined && (
        <View className="rounded-inner min-h-[36px] flex-row items-center gap-2 bg-surface-terminal pl-3">
          <Text
            selectable
            numberOfLines={1}
            className="flex-1 font-mono text-caption text-fg-terminal"
          >
            {command}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Copy command"
            hitSlop={8}
            onPress={() => clipboard.copy(command)}
            className="size-[36px] items-center justify-center"
          >
            <Icon
              accessible={false}
              name={clipboard.isCopied(command) ? "checkmark" : "copy-outline"}
              size={15}
              color={colors.fgTerminal}
            />
          </Pressable>
        </View>
      )}
      {copyStatus !== undefined && (
        <Text
          accessibilityLiveRegion="polite"
          testID="bot-chat-model-fix-copy-status"
          className="text-caption text-fg-muted"
        >
          {copyStatus}
        </Text>
      )}
      <View className="flex-row gap-2">
        {copy.actions.map((action) => (
          <View key={action.label} className="flex-1">
            <Button
              variant={action.primary ? "primary" : "secondary"}
              testID={`bot-chat-model-fix-${action.kind}`}
              disabled={action.kind === "sign_in" && signingIn}
              onPress={() => {
                if (action.kind === "install_guide" && fix?.kind === "install") {
                  void openLink(fix.guideUrl);
                } else if (action.kind === "sign_in" && fix?.kind === "sign_in") {
                  onSignIn(fix.codingPlan);
                } else if (action.kind === "add_credit" && action.href) {
                  void openLink(action.href);
                } else {
                  onOpenModelSettings();
                }
              }}
            >
              {action.label}
            </Button>
          </View>
        ))}
      </View>
    </View>
  );
}
