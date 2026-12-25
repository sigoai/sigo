// Mobile Bot DecisionCard (boards BotDecisionCard platform=ios, IOSBotChat page=chat/card; Decisions 0050, 0053).
// Reused across BotConversation, full-screen Decision card page (page=card), and One-by-one queue mode.
// Supports all 5 variants (question, guardrail, delivery, error, setting) and 4 visual states (open, resolved, resolvedElsewhere, stale).
import {
  approvalCause,
  formatDecisionResolvedLine,
  isTurnErrorCard,
  reviewApproval,
  type BotDecisionAnswer,
  type BotDecisionCardView,
} from "@sigo/bots/contract";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { botDecisionCardStyles as styles } from "./BotDecisionCard.styles.ts";
import { BotDecisionCardFooter, type ComposeMode } from "./BotDecisionCardActions.tsx";
import { DecisionCardBody } from "./BotDecisionCardDetails.tsx";

export interface BotDecisionCardProps {
  readonly card: BotDecisionCardView;
  /** Current device label used to distinguish local settlement vs `"Approved on <Device>"`. */
  readonly currentDeviceLabel?: string | undefined;
  /** Relative time label (e.g. `"waiting 1 min"`, `"2 min ago"`). */
  readonly timeLabel?: string | undefined;
  /** Disable actions while a CAS mutation is in flight. */
  readonly pending?: boolean | undefined;
  /**
   * Submit a CAS decision answer (`question`, `guardrail`, `delivery`, `error`, `setting`). Resolves to whether it was
   * delivered; the card gives typed text back when it was not, and the caller says why.
   */
  readonly onAnswer?: ((answer: BotDecisionAnswer) => Promise<boolean>) | undefined;
  /** Open the underlying coding terminal (`"Open terminal"`). */
  readonly onOpenTerminal?: (() => void) | undefined;
  /** Send a quoted reply routed to the task's active coding terminal. Resolves like `onAnswer`. */
  readonly onReply?: ((text: string) => Promise<boolean>) | undefined;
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
  /** Bot name used in turn `Error` card copy (decision 0122). */
  readonly botName?: string | undefined;
  /** Open Bot settings at the Bot model section (`Open model settings` on a model `Error` card). */
  readonly onOpenModelSettings?: (() => void) | undefined;
  /** Open Bot settings, where a fresh start ends approvals caused by text from outside (decision 0198). */
  readonly onOpenBotSettings?: (() => void) | undefined;
  readonly testID?: string | undefined;
}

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
  onOpenBotSettings,
  testID = `bot-decision-card-${card.id}`,
}: BotDecisionCardProps) {
  const colors = useThemeColors();
  const [composeMode, setComposeMode] = useState<ComposeMode>(null);
  const [draft, setDraft] = useState("");
  const [openedText, setOpenedText] = useState<string | null>(null);

  // A new version of the card can hold other text, so it has to be opened again.
  const textKey = `${card.id}:${card.version}`;
  const review =
    card.kind === "guardrail" ? reviewApproval(card.payload, openedText === textKey) : undefined;

  const cause =
    card.kind === "guardrail" ? approvalCause(card.payload, botName ?? "The Bot") : undefined;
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

  function deliverCompose(text: string): Promise<boolean> | undefined {
    switch (composeMode) {
      case "reply":
        return card.kind === "question" && onAnswer && !onReply
          ? onAnswer({ kind: "text", text })
          : onReply?.(text);
      case "decline":
        return onAnswer?.({ decision: "reject", note: text });
      case "retry_direction":
        return onAnswer?.({ decision: "retry_direction", instruction: text });
      case "request_changes":
        return onAnswer?.({ decision: "request_changes", note: text });
      case null:
        return undefined;
    }
  }

  async function submitCompose() {
    const trimmed = draft.trim();
    if (!trimmed || disabled) return;
    const mode = composeMode;
    const delivery = deliverCompose(trimmed);
    setDraft("");
    setComposeMode(null);
    if ((await delivery) !== false) return;
    // Not delivered: the text comes back unless something newer is being typed.
    setDraft((current) => current || trimmed);
    setComposeMode((current) => current ?? mode);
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

      <DecisionCardBody
        card={card}
        review={review}
        cause={cause}
        onShowFullText={() => setOpenedText(textKey)}
        isStale={isStale}
        disabled={disabled}
        previewBusy={previewBusy}
        settingContent={settingContent}
        botName={botName}
        onOpenPreview={onOpenPreview}
        onWakePreview={onWakePreview}
        onOpenFileDiff={onOpenFileDiff}
        onOpenMedia={onOpenMedia}
        onAnswer={onAnswer}
        onTyped={() => setComposeMode("reply")}
        testID={testID}
      />

      <BotDecisionCardFooter
        card={card}
        review={review}
        turnError={turnError}
        disabled={disabled}
        hasTerminal={hasTerminal}
        composeMode={composeMode}
        setComposeMode={setComposeMode}
        draft={draft}
        setDraft={setDraft}
        submitCompose={() => void submitCompose()}
        onAnswer={onAnswer}
        onOpenTerminal={onOpenTerminal}
        onOpenModelSettings={onOpenModelSettings}
        onOpenBotSettings={cause?.kind === "outside_text" ? onOpenBotSettings : undefined}
        testID={testID}
      />
    </View>
  );
}
