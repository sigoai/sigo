// Bot DecisionCard details: turn-error output and the per-kind card body.
import {
  isTurnErrorCard,
  type ApprovalCause,
  type ApprovalReview,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type ErrorDecisionPayload,
  type QuestionDecisionOption,
  type QuestionDecisionQuestion,
} from "@sigo/bots/contract";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Checkbox } from "../../primitives/checkbox/Checkbox.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { ApprovalText } from "./ApprovalText.tsx";
import { botDecisionCardStyles as styles } from "./BotDecisionCard.styles.ts";
import { DeliveryEvidence } from "./BotDecisionCardDelivery.tsx";
import { useQuestionSteps } from "./useQuestionSteps.ts";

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
  onTyped,
  testID,
}: {
  readonly card: BotDecisionCardView;
  /** Only on a guardrail card. */
  readonly review: ApprovalReview | undefined;
  /** Only on a guardrail card. */
  readonly cause: ApprovalCause | undefined;
  readonly onShowFullText: () => void;
  readonly isStale: boolean;
  readonly disabled: boolean;
  readonly previewBusy: boolean;
  readonly settingContent: ReactNode;
  readonly botName: string | undefined;
  readonly onOpenPreview?: (() => void) | undefined;
  readonly onWakePreview?: (() => void) | undefined;
  readonly onOpenFileDiff?: ((filePath?: string) => void) | undefined;
  readonly onOpenMedia?: ((mediaId: string) => void) | undefined;
  readonly onAnswer: ((answer: BotDecisionAnswer) => Promise<boolean>) | undefined;
  /** The agent's own `Other`: opens the card's reply, since it takes a typed answer. */
  readonly onTyped: () => void;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const turnError = card.kind === "error" && isTurnErrorCard(card) ? card.payload : undefined;
  return (
    <>
      {/* Question body: one question, or several asked in turn (decision 0141) */}
      {card.kind === "question" &&
        (card.payload.questions ? (
          <QuestionSteps
            key={card.id}
            questions={card.payload.questions}
            disabled={disabled}
            onPicks={(picks) => void onAnswer?.({ kind: "picks", picks })}
            onTyped={onTyped}
            testID={testID}
          />
        ) : (
          <View className="gap-2.5">
            <Text className="text-body text-fg">{card.payload.prompt}</Text>
            {card.payload.options.length > 0 && (
              <QuestionOptions
                options={card.payload.options}
                disabled={disabled}
                onPick={(option) =>
                  void onAnswer?.({ kind: "option", optionKey: option.key, label: option.label })
                }
                onTyped={onTyped}
                testID={testID}
              />
            )}
          </View>
        ))}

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

/** The agent's own options; a multiple choice's (`checked` given) are checkboxes that toggle. */
function QuestionOptions({
  options,
  checked,
  disabled,
  onPick,
  onTyped,
  testID,
}: {
  readonly options: readonly QuestionDecisionOption[];
  readonly checked?: readonly string[] | undefined;
  readonly disabled: boolean;
  readonly onPick: (option: QuestionDecisionOption) => void;
  readonly onTyped: () => void;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  return (
    <View className="gap-2">
      {options.map((option) => {
        const box = checked !== undefined && !option.typed;
        const on = box && checked.includes(option.key);
        return (
          <Pressable
            key={option.key}
            testID={`${testID}-option-${option.key}`}
            accessibilityRole={box ? "checkbox" : "button"}
            accessibilityLabel={`${option.key} ${option.label}`}
            accessibilityState={box ? { disabled, checked: on } : { disabled }}
            disabled={disabled}
            onPress={() => (option.typed ? onTyped() : onPick(option))}
            style={[
              styles.optionButton,
              { backgroundColor: colors.fillKey },
              disabled && styles.dimmed,
            ]}
          >
            {box ? (
              <Checkbox checked={on} size="sm" />
            ) : (
              <Text className="font-mono text-label text-fg-subtle">{option.key}</Text>
            )}
            <View className="flex-1 gap-0.5">
              <Text className="text-body font-medium text-fg">{option.label}</Text>
              {option.description && (
                <Text className="text-label text-fg-subtle">{option.description}</Text>
              )}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Several questions asked together, one after another, sent at once after the last (decision 0141). */
function QuestionSteps({
  questions,
  disabled,
  onPicks,
  onTyped,
  testID,
}: {
  readonly questions: readonly QuestionDecisionQuestion[];
  readonly disabled: boolean;
  readonly onPicks: (picks: readonly (readonly string[])[]) => void;
  readonly onTyped: () => void;
  readonly testID: string;
}) {
  const { step, last, chosen, multiple, choose, advance, back } = useQuestionSteps(
    questions,
    onPicks,
  );
  const current = questions[step];
  if (!current) return null;
  return (
    <View className="gap-2.5">
      <Text testID={`${testID}-step`} className="text-label text-fg-subtle">
        {[current.header, `${step + 1} of ${questions.length}`].filter(Boolean).join(" · ")}
      </Text>
      <Text className="text-body text-fg">{current.question}</Text>
      <QuestionOptions
        key={step}
        options={current.options}
        checked={multiple ? chosen : undefined}
        disabled={disabled}
        onPick={(option) => choose(option.key)}
        onTyped={onTyped}
        testID={testID}
      />
      {(step > 0 || multiple) && (
        <View className="flex-row items-center">
          {step > 0 && (
            <Pressable
              testID={`${testID}-back`}
              accessibilityRole="button"
              disabled={disabled}
              onPress={back}
              className="h-[44px] justify-center px-[2px]"
            >
              <Text className="text-body font-medium text-accent underline">Back</Text>
            </Pressable>
          )}
          <View className="flex-1" />
          {multiple && (
            <Pressable
              testID={`${testID}-next`}
              accessibilityRole="button"
              accessibilityState={{ disabled: disabled || chosen.length === 0 }}
              disabled={disabled || chosen.length === 0}
              onPress={advance}
              className="h-[44px] justify-center px-[2px]"
            >
              <Text
                className={`text-body font-medium underline ${chosen.length === 0 ? "text-fg-disabled" : "text-accent"}`}
              >
                {last ? "Send" : "Next"}
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
