// Bot DecisionCard details: turn-error output and the per-kind card body.
import {
  isTurnErrorCard,
  formatApprovalCut,
  type ApprovalReviewField,
  type ApprovalCause,
  type ApprovalReview,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type ErrorDecisionPayload,
  type QuestionDecisionOption,
} from "@sigo/bots/contract";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { ApprovalText } from "./ApprovalText.tsx";
import { botDecisionCardStyles as styles } from "./BotDecisionCard.styles.ts";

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
          {`${botName} does not rerun it on its own, because it may have already run tools.${payload.retryItemId !== undefined ? " Retry sends it again." : ""}${payload.retryTurnId !== undefined ? " Retry runs it again." : ""}`}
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
  review,
  cause,
  onShowFullText,
  fullTextOpened,
  isStale,
  disabled,
  settingContent,
  botName,
  onAnswer,
  testID,
}: {
  readonly card: BotDecisionCardView;
  /** Only on a guardrail card. */
  readonly review: ApprovalReview | undefined;
  /** Only on a guardrail card. */
  readonly cause: ApprovalCause | undefined;
  readonly onShowFullText: () => void;
  readonly fullTextOpened: boolean;
  readonly isStale: boolean;
  readonly disabled: boolean;
  readonly settingContent: ReactNode;
  readonly botName: string | undefined;
  readonly onAnswer: ((answer: BotDecisionAnswer) => Promise<boolean>) | undefined;
  readonly testID: string;
}) {
  const turnError = card.kind === "error" && isTurnErrorCard(card) ? card.payload : undefined;
  if (card.kind === "question" && card.payload.proposal && review) {
    const [description, ...checks] = review.fields;
    return (
      <View className="gap-2.5">
        {description && <ProposalText field={description} />}
        <Text className="text-callout font-medium text-fg-muted">It is done when</Text>
        {checks.map((field) => (
          <View key={field.label} className="flex-row gap-2">
            <Text className="text-body text-fg">•</Text>
            <ProposalText field={field} />
          </View>
        ))}
        <Text className="text-label text-fg-muted">
          {botName ?? "The Bot"} wrote this from what was said there. Start gives it to an agent, as
          if you had asked.
        </Text>
        {review.state === "closed" && (
          <>
            <Button
              variant="secondary"
              full
              testID={`${testID}-show-full-text`}
              onPress={onShowFullText}
            >
              Show full text
            </Button>
            <Text className="text-label text-fg-muted">{review.reason}</Text>
          </>
        )}
        {card.payload.options.map((option) => {
          const start = option.key === "start";
          return (
            <Button
              key={option.key}
              testID={`${testID}-option-${option.key}`}
              full
              variant={start ? "primary" : "secondary"}
              disabled={disabled || (start && review.state !== "ready")}
              onPress={() =>
                void onAnswer?.({
                  kind: "option",
                  optionKey: option.key,
                  label: option.label,
                  ...(start && fullTextOpened && { fullTextOpened: true }),
                })
              }
            >
              {option.label}
            </Button>
          );
        })}
      </View>
    );
  }
  return (
    <>
      {card.kind === "question" && (
        <View className="gap-2.5">
          <Text className="text-body text-fg">{card.payload.prompt}</Text>
          {card.payload.options.length > 0 && (
            <QuestionOptions
              options={card.payload.options}
              disabled={disabled}
              onPick={(option) =>
                void onAnswer?.({ kind: "option", optionKey: option.key, label: option.label })
              }
              testID={testID}
            />
          )}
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
            <Text className="text-body font-semibold text-fg">{cause?.label}</Text>
          </View>
          <View className="gap-1.5">
            {review && (
              <ApprovalText
                review={review}
                stale={isStale}
                onShowFullText={onShowFullText}
                testID={testID}
              />
            )}
            {cause?.detail !== undefined && (
              <Text className="text-label text-fg-subtle">{cause.detail}</Text>
            )}
          </View>
        </View>
      )}

      {/* Turn Error body: model failure or interrupted turn (decision 0122) */}
      {turnError && (
        <TurnErrorBody payload={turnError} botName={botName ?? "The Bot"} stale={isStale} />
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

function QuestionOptions({
  options,
  disabled,
  onPick,
  testID,
}: {
  readonly options: readonly QuestionDecisionOption[];
  readonly disabled: boolean;
  readonly onPick: (option: QuestionDecisionOption) => void;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  return (
    <View className="gap-2">
      {options.map((option) => (
        <Pressable
          key={option.key}
          testID={`${testID}-option-${option.key}`}
          accessibilityRole="button"
          accessibilityLabel={`${option.key} ${option.label}`}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => onPick(option)}
          style={[
            styles.optionButton,
            { backgroundColor: colors.fillKey },
            disabled && styles.dimmed,
          ]}
        >
          <Text className="font-mono text-label text-fg-subtle">{option.key}</Text>
          <View className="flex-1 gap-0.5">
            <Text className="text-body font-medium text-fg">{option.label}</Text>
            {option.description && (
              <Text className="text-label text-fg-subtle">{option.description}</Text>
            )}
          </View>
        </Pressable>
      ))}
    </View>
  );
}

function ProposalText({ field }: { readonly field: ApprovalReviewField }) {
  return (
    <View className="shrink">
      <Text className="text-body text-fg">{field.text}</Text>
      {field.hidden > 0 && (
        <Text className="text-label font-semibold text-fg-muted">
          {formatApprovalCut(field.hidden)}
        </Text>
      )}
    </View>
  );
}
