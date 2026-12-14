// Bot DecisionCard details: turn-error output and the per-kind card body.
import {
  isTurnErrorCard,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type ErrorDecisionPayload,
} from "@sigo/bots/contract";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { botDecisionCardStyles as styles } from "./BotDecisionCard.styles.ts";
import { DeliveryEvidence } from "./BotDecisionCardDelivery.tsx";

function TurnErrorBody({
  payload,
  botName,
  stale,
}: {
  readonly payload: ErrorDecisionPayload;
  readonly botName: string;
  readonly stale: boolean;
}) {
  const colors = useThemeColors();
  if (payload.cause === "interrupted") {
    return (
      <View className="gap-2.5">
        <Text className="text-body text-fg">{payload.summary}</Text>
        {payload.quote !== undefined && (
          <View style={[styles.quote, { borderLeftColor: colors.lineControl }]}>
            <Text className="text-body text-fg-muted">{payload.quote}</Text>
          </View>
        )}
        <Text className="text-label text-fg-subtle">
          {`${botName} does not rerun it on its own, because it may have already run tools.${payload.retryItemId !== undefined ? " Retry sends it again." : ""}`}
        </Text>
      </View>
    );
  }
  const tail = payload.outputTail ?? [];
  return (
    <View className="gap-2.5">
      <Text className="text-body text-fg">{payload.summary}</Text>
      {tail.length > 0 && (
        <View className="gap-2" accessibilityLabel="Last output">
          <Text className="text-label font-semibold text-fg-muted">
            {`Last output from ${payload.agentLabel ?? "the agent"}`}
          </Text>
          <View className="rounded-xl bg-surface-terminal px-3 py-2.5">
            <Text
              selectable
              className={`font-mono text-label ${stale ? "text-fg-terminal-dim" : "text-fg-terminal"}`}
            >
              {tail.join("\n")}
            </Text>
          </View>
        </View>
      )}
      <Text className="text-label text-fg-subtle">
        {`${payload.retryItemId !== undefined ? "Retry sends your last message again. " : ""}If it keeps failing, switch ${botName} to another model.`}
      </Text>
    </View>
  );
}

export function DecisionCardBody({
  card,
  isStale,
  disabled,
  previewBusy,
  settingContent,
  botName,
  onOpenPreview,
  onWakePreview,
  onOpenFileDiff,
  onOpenMedia,
  onAnswer,
  testID,
}: {
  readonly card: BotDecisionCardView;
  readonly isStale: boolean;
  readonly disabled: boolean;
  readonly previewBusy: boolean;
  readonly settingContent: ReactNode;
  readonly botName: string | undefined;
  readonly onOpenPreview?: (() => void) | undefined;
  readonly onWakePreview?: (() => void) | undefined;
  readonly onOpenFileDiff?: ((filePath?: string) => void) | undefined;
  readonly onOpenMedia?: ((mediaId: string) => void) | undefined;
  readonly onAnswer: ((answer: BotDecisionAnswer) => void) | undefined;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const turnError = card.kind === "error" && isTurnErrorCard(card) ? card.payload : undefined;
  return (
    <>
      {/* Question body */}
      {card.kind === "question" && (
        <View className="gap-2.5">
          <Text className="text-body text-fg">{card.payload.prompt}</Text>
          <View className="gap-2">
            {card.payload.options.map((option) => (
              <Pressable
                key={option.key}
                testID={`${testID}-option-${option.key}`}
                accessibilityRole="button"
                accessibilityLabel={`${option.key} ${option.label}`}
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() =>
                  onAnswer?.({ kind: "option", optionKey: option.key, label: option.label })
                }
                style={[
                  styles.optionButton,
                  { backgroundColor: colors.fillKey },
                  disabled && styles.dimmed,
                ]}
              >
                <Text className="font-mono text-label text-fg-subtle">{option.key}</Text>
                <Text className="flex-1 text-body font-medium text-fg">{option.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}

      {/* Guardrail body */}
      {card.kind === "guardrail" && (
        <View className="gap-3">
          <View
            testID={`${testID}-rule`}
            className={`gap-0.5 rounded-xl px-3 py-2.5 ${
              isStale ? "bg-fill-faint" : "bg-status-attention-dim"
            }`}
          >
            <Text className="text-label text-fg-muted">Trigger rule</Text>
            <Text className="text-body font-semibold text-fg">{card.payload.ruleLabel}</Text>
          </View>
          <View className="gap-1.5">
            <Text className="text-label text-fg-subtle">Pending action</Text>
            <View className="rounded-xl bg-surface-terminal px-3 py-2.5">
              <Text
                selectable
                className={`font-mono text-label ${
                  isStale ? "text-fg-terminal-dim" : "text-fg-terminal"
                }`}
              >
                {card.payload.actionCommand}
              </Text>
            </View>
            {card.payload.detail !== undefined && (
              <Text className="text-label text-fg-subtle">{card.payload.detail}</Text>
            )}
          </View>
        </View>
      )}

      {/* Turn Error body: model failure or interrupted turn (decision 0122) */}
      {turnError && (
        <TurnErrorBody payload={turnError} botName={botName ?? "The Bot"} stale={isStale} />
      )}

      {/* Error body */}
      {card.kind === "error" && turnError === undefined && (
        <View className="gap-2.5">
          <Text className="text-body text-fg">{card.payload.summary}</Text>
          {card.payload.tried.length > 0 && (
            <View className="gap-1">
              <Text className="text-label font-semibold text-fg-muted">Tried so far</Text>
              {card.payload.tried.map((item) => (
                <View key={item} className="flex-row items-start gap-2">
                  <View className="mt-2 h-1.5 w-1.5 rounded-full bg-fg-subtle" />
                  <Text className="flex-1 text-body text-fg">{item}</Text>
                </View>
              ))}
            </View>
          )}
          {card.payload.logRef !== undefined && (
            <View className="flex-row items-center gap-2 rounded-lg border border-line-hair bg-surface-card-dim px-3 py-2">
              <Icon
                accessible={false}
                name="document-text-outline"
                size={14}
                color={colors.fgMuted}
              />
              <Text numberOfLines={1} className="flex-1 font-mono text-caption text-fg-muted">
                {card.payload.logRef}
              </Text>
            </View>
          )}
        </View>
      )}

      {/* Delivery body */}
      {card.kind === "delivery" && (
        <DeliveryEvidence
          card={card}
          isStale={isStale}
          disabled={disabled}
          previewBusy={previewBusy}
          onOpenPreview={onOpenPreview}
          onWakePreview={onWakePreview}
          onOpenFileDiff={onOpenFileDiff}
          onOpenMedia={onOpenMedia}
          testPrefix={testID}
        />
      )}

      {/* Setting body */}
      {card.kind === "setting" && (
        <View className="gap-2.5">
          <Text className="text-body text-fg">{card.payload.prompt}</Text>
          {settingContent}
        </View>
      )}
    </>
  );
}
