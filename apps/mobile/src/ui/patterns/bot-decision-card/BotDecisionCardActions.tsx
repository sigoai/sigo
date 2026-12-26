// Bot DecisionCard footer: inline compose box and the per-kind action buttons (Decision 0053).
import {
  canRetryTurn,
  type ApprovalReview,
  type BotDecisionCardView,
  type ErrorDecisionPayload,
} from "@sigo/bots/contract";
import { Pressable, Text, TextInput, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { botDecisionCardStyles as styles } from "./BotDecisionCard.styles.ts";
import type { BotDecisionCardProps } from "./BotDecisionCard.tsx";

export type ComposeMode = "reply" | "decline" | "retry_direction" | "request_changes" | null;

export function BotDecisionCardFooter({
  card,
  review,
  turnError,
  disabled,
  hasTerminal,
  composeMode,
  setComposeMode,
  draft,
  setDraft,
  submitCompose,
  onAnswer,
  onOpenTerminal,
  onOpenModelSettings,
  onOpenBotSettings,
  testID,
}: {
  readonly card: BotDecisionCardView;
  /** Only on a guardrail card. */
  readonly review: ApprovalReview | undefined;
  readonly turnError: ErrorDecisionPayload | undefined;
  readonly disabled: boolean;
  readonly hasTerminal: boolean;
  readonly composeMode: ComposeMode;
  readonly setComposeMode: (update: ComposeMode | ((current: ComposeMode) => ComposeMode)) => void;
  readonly draft: string;
  readonly setDraft: (text: string) => void;
  readonly submitCompose: () => void;
  readonly onAnswer: BotDecisionCardProps["onAnswer"];
  readonly onOpenTerminal: (() => void) | undefined;
  readonly onOpenModelSettings: (() => void) | undefined;
  readonly onOpenBotSettings: (() => void) | undefined;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  return (
    <>
      {/* Inline note / reply compose box */}
      {composeMode !== null && !disabled && (
        <View
          testID={`${testID}-compose`}
          className="gap-2 rounded-xl border border-line-hair bg-surface-card-dim p-2.5"
        >
          <TextInput
            testID={`${testID}-compose-input`}
            value={draft}
            onChangeText={setDraft}
            placeholder={
              composeMode === "decline"
                ? "Explain why to decline…"
                : composeMode === "retry_direction"
                  ? "Describe another direction…"
                  : composeMode === "request_changes"
                    ? "Describe the changes you want…"
                    : "Reply directly to this task…"
            }
            placeholderTextColor={colors.fgSubtle}
            className="min-h-[40px] rounded-lg bg-surface-card px-3 py-2 text-body text-fg"
            multiline
          />
          <View className="flex-row justify-end gap-2">
            <Button
              size="small"
              variant="ghost"
              onPress={() => {
                setComposeMode(null);
                setDraft("");
              }}
            >
              Cancel
            </Button>
            <Button
              size="small"
              variant="primary"
              testID={`${testID}-compose-submit`}
              disabled={draft.trim().length === 0}
              onPress={submitCompose}
            >
              Send
            </Button>
          </View>
        </View>
      )}

      {/* Enlarged mobile action buttons (Decision 0053, IOSBotChat) */}
      <View className="gap-2 pt-1">
        {card.kind === "guardrail" && review && (
          <>
            {!disabled && review.state !== "ready" && (
              <Text testID={`${testID}-approve-reason`} className="text-label text-fg-muted">
                {review.reason}
              </Text>
            )}
            <Button
              variant="primary"
              full
              disabled={disabled || review.state !== "ready"}
              testID={`${testID}-approve`}
              onPress={() => void onAnswer?.({ decision: "approve", fullTextOpened: true })}
            >
              Approve
            </Button>
            <Button
              variant="secondary"
              full
              disabled={disabled}
              testID={`${testID}-decline`}
              onPress={() => setComposeMode((mode) => (mode === "decline" ? null : "decline"))}
            >
              Decline with note…
            </Button>
          </>
        )}

        {card.kind === "delivery" && (
          <>
            <Button
              variant="primary"
              full
              disabled={disabled}
              testID={`${testID}-approve-merge`}
              onPress={() => void onAnswer?.({ decision: "approve_merge" })}
            >
              Approve merge
            </Button>
            <Button
              variant="secondary"
              full
              disabled={disabled}
              testID={`${testID}-request-changes`}
              onPress={() =>
                setComposeMode((mode) => (mode === "request_changes" ? null : "request_changes"))
              }
            >
              Request changes…
            </Button>
          </>
        )}

        {turnError && (
          <>
            {canRetryTurn(turnError) && (
              <Button
                variant="primary"
                full
                disabled={disabled}
                testID={`${testID}-retry`}
                onPress={() => void onAnswer?.({ decision: "retry" })}
              >
                Retry
              </Button>
            )}
            {turnError.cause === "model" && (
              <Button
                variant="secondary"
                full
                disabled={disabled}
                testID={`${testID}-open-model-settings`}
                onPress={onOpenModelSettings}
              >
                Open model settings
              </Button>
            )}
            {(turnError.cause !== "model" || !canRetryTurn(turnError)) && (
              <Button
                variant="secondary"
                full
                disabled={disabled}
                testID={`${testID}-dismiss`}
                onPress={() => void onAnswer?.({ decision: "dismiss" })}
              >
                Dismiss
              </Button>
            )}
          </>
        )}

        {card.kind === "error" && turnError === undefined && (
          <>
            <Button
              variant="primary"
              full
              disabled={disabled}
              testID={`${testID}-retry-direction`}
              onPress={() =>
                setComposeMode((mode) => (mode === "retry_direction" ? null : "retry_direction"))
              }
            >
              Try another direction…
            </Button>
            <Button
              variant="secondary"
              full
              disabled={disabled}
              testID={`${testID}-cancel-task`}
              onPress={() => void onAnswer?.({ decision: "cancel_task" })}
            >
              Cancel task
            </Button>
          </>
        )}

        {onOpenBotSettings && (
          <Pressable
            testID={`${testID}-open-bot-settings`}
            accessibilityRole="button"
            accessibilityLabel="Open Bot settings"
            onPress={onOpenBotSettings}
            style={styles.centerAction}
          >
            <Text className="text-body font-medium text-accent underline">Open Bot settings</Text>
          </Pressable>
        )}

        {hasTerminal && (
          <Pressable
            testID={`${testID}-open-terminal`}
            accessibilityRole="button"
            accessibilityLabel="Open terminal"
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={onOpenTerminal}
            style={[styles.centerAction, disabled && styles.dimmed]}
          >
            <Text className="text-body font-medium text-accent underline">Open terminal</Text>
          </Pressable>
        )}

        <Pressable
          testID={`${testID}-reply`}
          accessibilityRole="button"
          accessibilityLabel="Reply"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => setComposeMode((mode) => (mode === "reply" ? null : "reply"))}
          style={[styles.centerAction, disabled && styles.dimmed]}
        >
          <Icon accessible={false} name="return-down-back" size={14} color={colors.fgMuted} />
          <Text className="text-body text-fg-muted">Reply</Text>
        </Pressable>
      </View>
    </>
  );
}
