// Mobile Bot DecisionCard (boards BotDecisionCard platform=ios, IOSBotChat page=chat/card; Decisions 0050, 0053).
// Reused across BotConversation, full-screen Decision card page (page=card), and One-by-one queue mode.
// Supports all 5 variants (question, guardrail, delivery, error, setting) and 4 visual states (open, resolved, resolvedElsewhere, stale).
import {
  formatDecisionResolvedLine,
  isTurnErrorCard,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type ErrorDecisionPayload,
} from "@sigo/bots/contract";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { MIN_HIT_TARGET } from "../../foundation/hitTarget.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";

export interface BotDecisionCardProps {
  readonly card: BotDecisionCardView;
  /** Current device label used to distinguish local settlement vs `"Approved on <Device>"`. */
  readonly currentDeviceLabel?: string | undefined;
  /** Relative time label (e.g. `"waiting 1 min"`, `"2 min ago"`). */
  readonly timeLabel?: string | undefined;
  /** Disable actions while a CAS mutation is in flight. */
  readonly pending?: boolean | undefined;
  /** Submit a CAS decision answer (`question`, `guardrail`, `delivery`, `error`, `setting`). */
  readonly onAnswer?: ((answer: BotDecisionAnswer) => void) | undefined;
  /** Open the underlying coding terminal (`"Open terminal"`). */
  readonly onOpenTerminal?: (() => void) | undefined;
  /** Send a quoted reply routed to the task's active coding terminal. */
  readonly onReply?: ((text: string) => void) | undefined;
  /** Open authenticated in-app Live Preview (`ready` state). */
  readonly onOpenPreview?: (() => void) | undefined;
  /** Wake an asleep environment and open Live Preview (`asleep` state). */
  readonly onWakePreview?: (() => void) | undefined;
  /** Disables the Live Preview button while opening or waking. */
  readonly previewBusy?: boolean | undefined;
  /** Open read-only diff viewer for the delivery proof (optional file path). */
  readonly onOpenFileDiff?: ((filePath?: string) => void) | undefined;
  /** Open QA screenshot or recording viewer. */
  readonly onOpenMedia?: ((mediaId: string) => void) | undefined;
  /** Optional rich body for `setting` cards. */
  readonly settingContent?: ReactNode | undefined;
  /** Bot name used in turn `Error` card copy (decision 0119). */
  readonly botName?: string | undefined;
  /** Open Bot settings at the Bot model section (`Open model settings` on a model `Error` card). */
  readonly onOpenModelSettings?: (() => void) | undefined;
  readonly testID?: string | undefined;
}

type ComposeMode = "reply" | "decline" | "retry_direction" | "request_changes" | null;

function visualStateOf(
  card: BotDecisionCardView,
  elsewhere: boolean,
): "open" | "resolved" | "resolvedElsewhere" | "stale" {
  if (card.status === "pending") return "open";
  if (card.status === "answered") return elsewhere ? "resolvedElsewhere" : "resolved";
  return "stale";
}

function kindMetaOf(
  card: BotDecisionCardView,
  stale: boolean,
): {
  readonly label: string;
  readonly icon: IconName;
  readonly tone: "attention" | "danger" | "muted";
} {
  if (stale) {
    return {
      label: card.status === "expired" ? "Expired" : "Stale request",
      icon: "ban-outline",
      tone: "muted",
    };
  }
  switch (card.kind) {
    case "question":
      return { label: "Question", icon: "help-circle-outline", tone: "attention" };
    case "guardrail":
      return { label: "Guardrail · needs approval", icon: "shield-outline", tone: "attention" };
    case "delivery":
      return { label: "To review", icon: "cube-outline", tone: "attention" };
    case "error":
      return {
        label: isTurnErrorCard(card) ? "Error" : "Failed",
        icon: "warning-outline",
        tone: "danger",
      };
    case "setting":
      return { label: "Setting", icon: "options-outline", tone: "muted" };
  }
}

function DeliveryEvidence({
  card,
  isStale,
  disabled,
  previewBusy,
  onOpenPreview,
  onWakePreview,
  onOpenFileDiff,
  onOpenMedia,
  testPrefix,
}: {
  readonly card: Extract<BotDecisionCardView, { readonly kind: "delivery" }>;
  readonly isStale: boolean;
  readonly disabled: boolean;
  readonly previewBusy: boolean;
  readonly onOpenPreview?: (() => void) | undefined;
  readonly onWakePreview?: (() => void) | undefined;
  readonly onOpenFileDiff?: ((filePath?: string) => void) | undefined;
  readonly onOpenMedia?: ((mediaId: string) => void) | undefined;
  readonly testPrefix: string;
}) {
  const colors = useThemeColors();
  const totalFiles = card.payload.totalFiles ?? card.payload.files?.length ?? 0;
  const visibleFiles = card.payload.files?.slice(0, 3) ?? [];
  const hiddenCount = Math.max(0, totalFiles - visibleFiles.length);
  const verifiedCount = card.payload.criteria.filter((item) => item.status === "verified").length;

  return (
    <View className="gap-3">
      {card.payload.summary.length > 0 && (
        <View className="gap-1.5">
          {card.payload.summary.map((line) => (
            <View key={line} className="flex-row items-start gap-2">
              <View className="mt-2 h-1.5 w-1.5 rounded-full bg-fg-subtle" />
              <Text className="flex-1 text-body text-fg">{line}</Text>
            </View>
          ))}
        </View>
      )}

      {card.payload.criteria.length > 0 && (
        <View className="gap-1.5">
          <Text className="text-label font-semibold text-fg-muted">
            {`Acceptance criteria · ${verifiedCount} / ${card.payload.criteria.length} verified`}
          </Text>
          {card.payload.criteria.map((criterion) => (
            <View key={criterion.id} className="flex-row items-start gap-2">
              <Icon
                accessible={false}
                name={
                  criterion.status === "verified"
                    ? "checkmark-circle"
                    : criterion.status === "failed"
                      ? "warning-outline"
                      : "ellipse-outline"
                }
                size={15}
                color={
                  criterion.status === "verified"
                    ? colors.statusDone
                    : criterion.status === "failed"
                      ? colors.danger
                      : colors.fgSubtle
                }
              />
              <Text className="flex-1 text-body text-fg">{criterion.text}</Text>
              {criterion.note !== undefined && (
                <Text className="text-label text-fg-subtle">{criterion.note}</Text>
              )}
            </View>
          ))}
        </View>
      )}

      {card.payload.checks.length > 0 && (
        <View className="flex-row flex-wrap gap-1.5">
          {card.payload.checks.map((check) => (
            <View
              key={check}
              className="flex-row items-center gap-1.5 rounded-full bg-fill-chip px-2.5 py-1"
            >
              <View
                className={`h-1.5 w-1.5 rounded-full ${isStale ? "bg-fg-subtle" : "bg-status-done"}`}
              />
              <Text className="text-label text-fg-muted">{check}</Text>
            </View>
          ))}
        </View>
      )}

      {card.payload.media !== undefined && card.payload.media.length > 0 && (
        <View className="flex-row gap-2">
          {card.payload.media.slice(0, 3).map((item) => (
            <Pressable
              key={item.id}
              testID={`${testPrefix}-media-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              onPress={() => onOpenMedia?.(item.id)}
              className="min-w-0 flex-1 gap-1"
            >
              <View className="h-[68px] items-center justify-center rounded-lg border border-line-hair bg-surface-card-dim">
                <Icon
                  accessible={false}
                  name={item.kind === "recording" ? "play" : "browsers-outline"}
                  size={18}
                  color={colors.fgMuted}
                />
              </View>
              <Text numberOfLines={1} className="text-caption text-fg-subtle">
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {card.payload.previewState !== undefined && (
        <View
          testID={`${testPrefix}-preview`}
          className="flex-row items-center gap-2.5 rounded-xl border border-line-hair bg-surface-card-dim px-3 py-2.5"
        >
          <Icon
            accessible={false}
            name={
              card.payload.previewState === "asleep"
                ? "moon-outline"
                : card.payload.previewState === "unavailable"
                  ? "ban-outline"
                  : "lock-closed-outline"
            }
            size={16}
            color={colors.fgMuted}
          />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text numberOfLines={1} className="text-body font-semibold text-fg">
              {card.payload.previewState === "unavailable"
                ? "Not previewable"
                : card.payload.previewState === "asleep"
                  ? "Preview asleep"
                  : (card.payload.previewTitle ?? "Live preview")}
            </Text>
            <Text className="text-label text-fg-subtle">
              {card.payload.previewNote ??
                (card.payload.previewState === "unavailable"
                  ? "No web preview available for this change"
                  : card.payload.previewState === "asleep"
                    ? "Computer idle; wakes on demand"
                    : "End-to-end encrypted, opens only on your trusted devices")}
            </Text>
          </View>
          {card.payload.previewState === "ready" && (
            <Button
              size="small"
              variant="secondary"
              disabled={disabled || previewBusy}
              testID={`${testPrefix}-open-preview`}
              onPress={() => onOpenPreview?.()}
            >
              {previewBusy ? "Opening…" : "Open preview"}
            </Button>
          )}
          {card.payload.previewState === "asleep" && (
            <Button
              size="small"
              variant="secondary"
              disabled={disabled || previewBusy}
              testID={`${testPrefix}-wake-preview`}
              onPress={() => (onWakePreview ?? onOpenPreview)?.()}
            >
              {previewBusy ? "Waking…" : "Wake and preview"}
            </Button>
          )}
        </View>
      )}

      {visibleFiles.length > 0 && (
        <View className="gap-1.5">
          <Text className="text-label font-semibold text-fg-muted">
            {`Changes · ${totalFiles} ${totalFiles === 1 ? "file" : "files"}`}
          </Text>
          <View className="overflow-hidden rounded-xl border border-line-hair bg-surface-card-dim">
            {visibleFiles.map((file, index) => (
              <Pressable
                key={file.path}
                testID={`${testPrefix}-file-${index}`}
                accessibilityRole="button"
                accessibilityLabel={`Inspect diff for ${file.path}`}
                onPress={() => onOpenFileDiff?.(file.path)}
                style={[
                  styles.fileRow,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: colors.lineHair,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  className="min-w-0 flex-1 font-mono text-caption text-fg-muted"
                >
                  {file.path}
                </Text>
                {file.binary ? (
                  <Text className="font-mono text-caption text-fg-subtle">binary</Text>
                ) : (
                  <View className="flex-row items-center gap-1.5">
                    <Text className="font-mono text-caption text-fg-diff-added">{`+${file.add}`}</Text>
                    <Text className="font-mono text-caption text-fg-diff-removed">{`−${file.del}`}</Text>
                  </View>
                )}
              </Pressable>
            ))}
          </View>
          {hiddenCount > 0 && (
            <Pressable
              testID={`${testPrefix}-changes-more`}
              accessibilityRole="button"
              onPress={() => onOpenFileDiff?.(undefined)}
              style={styles.linkButton}
            >
              <Text className="text-label font-medium text-accent">
                {`${hiddenCount} more ${hiddenCount === 1 ? "file" : "files"}`}
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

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

export function BotDecisionCard({
  card,
  currentDeviceLabel,
  timeLabel,
  pending = false,
  onAnswer,
  onOpenTerminal,
  onReply,
  onOpenPreview,
  onWakePreview,
  previewBusy = false,
  onOpenFileDiff,
  onOpenMedia,
  settingContent,
  botName,
  onOpenModelSettings,
  testID = `bot-decision-card-${card.id}`,
}: BotDecisionCardProps) {
  const colors = useThemeColors();
  const [composeMode, setComposeMode] = useState<ComposeMode>(null);
  const [draft, setDraft] = useState("");

  const resolvedInfo = formatDecisionResolvedLine(card, currentDeviceLabel);
  const visualState = visualStateOf(card, resolvedInfo.elsewhere);
  const isStale = visualState === "stale";
  const isLine = visualState === "resolved" || visualState === "resolvedElsewhere";
  const disabled = isStale || pending;
  const taskLabel = card.taskNumber !== undefined ? `#${card.taskNumber}` : "";
  const meta = kindMetaOf(card, isStale);

  if (isLine) {
    return (
      <View
        testID={testID}
        accessibilityLabel={`${resolvedInfo.text}${taskLabel ? `, ${taskLabel}` : ""}`}
        className="flex-row items-center gap-2 rounded-card border border-line-hair bg-surface-card px-3.5 py-2.5"
      >
        <Icon
          accessible={false}
          name={visualState === "resolvedElsewhere" ? "phone-portrait-outline" : "checkmark-circle"}
          size={15}
          color={visualState === "resolvedElsewhere" ? colors.fgSubtle : colors.statusDone}
        />
        <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
          {resolvedInfo.text}
        </Text>
        {taskLabel !== "" && (
          <Text className="font-mono text-caption text-fg-subtle">{taskLabel}</Text>
        )}
        {timeLabel !== undefined && (
          <Text className="text-caption text-fg-subtle">{timeLabel}</Text>
        )}
      </View>
    );
  }

  function submitCompose() {
    const trimmed = draft.trim();
    if (!trimmed || disabled) return;
    if (composeMode === "reply") {
      if (card.kind === "question" && onAnswer && !onReply) {
        onAnswer({ kind: "text", text: trimmed });
      } else {
        onReply?.(trimmed);
      }
    } else if (composeMode === "decline") {
      onAnswer?.({ decision: "reject", note: trimmed });
    } else if (composeMode === "retry_direction") {
      onAnswer?.({ decision: "retry_direction", instruction: trimmed });
    } else if (composeMode === "request_changes") {
      onAnswer?.({ decision: "request_changes", note: trimmed });
    }
    setDraft("");
    setComposeMode(null);
  }

  const turnError = card.kind === "error" && isTurnErrorCard(card) ? card.payload : undefined;
  const hasTerminal =
    onOpenTerminal !== undefined &&
    (card.kind === "guardrail" ||
      (card.kind === "error" && turnError === undefined) ||
      (card.kind === "delivery" && card.payload.terminalRef !== undefined) ||
      (card.kind === "question" && card.payload.terminalRef !== undefined));

  const toneColor =
    meta.tone === "attention"
      ? colors.statusAttention
      : meta.tone === "danger"
        ? colors.danger
        : colors.fgSubtle;

  return (
    <View
      testID={testID}
      style={[
        styles.card,
        {
          backgroundColor: isStale ? colors.surfaceCardDim : colors.surfaceCard,
          borderColor:
            !isStale && card.kind === "guardrail" ? colors.statusAttentionRing : colors.lineHair,
        },
      ]}
    >
      {/* Header */}
      <View className="flex-row items-center gap-2">
        <Icon accessible={false} name={meta.icon} size={15} color={toneColor} />
        <Text
          className={`text-label font-semibold ${
            meta.tone === "attention"
              ? "text-status-attention"
              : meta.tone === "danger"
                ? "text-danger"
                : "text-fg-subtle"
          }`}
        >
          {meta.label}
        </Text>
        {taskLabel !== "" && (
          <Text className="font-mono text-caption text-fg-subtle">{taskLabel}</Text>
        )}
        <View className="flex-1" />
        {card.kind === "delivery" &&
          (card.payload.additions !== undefined || card.payload.deletions !== undefined) && (
            <Text className="font-mono text-caption">
              <Text className="text-fg-diff-added">{`+${card.payload.additions ?? 0}`}</Text>{" "}
              <Text className="text-fg-diff-removed">{`−${card.payload.deletions ?? 0}`}</Text>
            </Text>
          )}
        {!isStale && timeLabel !== undefined && (
          <Text className="text-label text-fg-subtle">{timeLabel}</Text>
        )}
      </View>

      <Text className={`text-title font-semibold ${isStale ? "text-fg-muted" : "text-fg"}`}>
        {card.payload.title}
      </Text>

      {isStale && (
        <View
          testID={`${testID}-stale`}
          className="flex-row items-center gap-2 rounded-lg bg-fill-faint px-3 py-2"
        >
          <Icon accessible={false} name="ban-outline" size={14} color={colors.fgSubtle} />
          <Text className="flex-1 text-label text-fg-muted">
            {card.staleReason ?? "Expired · request is no longer active"}
          </Text>
        </View>
      )}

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

      {/* Turn Error body: model failure or interrupted turn (decision 0119) */}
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
        {card.kind === "guardrail" && (
          <>
            <Button
              variant="primary"
              full
              disabled={disabled}
              testID={`${testID}-approve`}
              onPress={() => onAnswer?.({ decision: "approve" })}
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
              onPress={() => onAnswer?.({ decision: "approve_merge" })}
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
            {turnError.retryItemId !== undefined && (
              <Button
                variant="primary"
                full
                disabled={disabled}
                testID={`${testID}-retry`}
                onPress={() => onAnswer?.({ decision: "retry" })}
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
            {(turnError.cause !== "model" || turnError.retryItemId === undefined) && (
              <Button
                variant="secondary"
                full
                disabled={disabled}
                testID={`${testID}-dismiss`}
                onPress={() => onAnswer?.({ decision: "dismiss" })}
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
              onPress={() => onAnswer?.({ decision: "cancel_task" })}
            >
              Cancel task
            </Button>
          </>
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
            <Text className="text-body font-medium text-accent">Open terminal</Text>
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
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  optionButton: {
    minHeight: MIN_HIT_TARGET,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  fileRow: {
    minHeight: 40,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  linkButton: {
    minHeight: 36,
    justifyContent: "center",
    alignSelf: "flex-start",
  },
  centerAction: {
    minHeight: MIN_HIT_TARGET,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  dimmed: { opacity: 0.55 },
  quote: { borderLeftWidth: 2, paddingLeft: 12, paddingVertical: 2 },
});
