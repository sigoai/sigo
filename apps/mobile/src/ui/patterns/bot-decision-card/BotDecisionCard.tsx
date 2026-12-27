// Mobile Bot DecisionCard (boards BotDecisionCard platform=ios, IOSBotChat page=chat/card; Decisions 0050, 0053).
// Supports the variants question, guardrail, error and setting, one line for old cards about a task, and 4 visual states
// (open, resolved, resolvedElsewhere, stale).
import {
  formatDecisionResolvedLine,
  isTurnErrorCard,
  type BotDecisionAnswer,
  type BotDecisionCardView,
} from "@sigo/bots/contract";
import { useApprovalReview } from "@sigo/bots/headless";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { botDecisionCardStyles as styles } from "./BotDecisionCard.styles.ts";
import { BotDecisionCardFooter, type ComposeMode } from "./BotDecisionCardActions.tsx";
import { DecisionCardBody } from "./BotDecisionCardDetails.tsx";
import { DecisionOrigin } from "./DecisionOrigin.tsx";

export interface BotDecisionCardProps {
  readonly card: BotDecisionCardView;
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  /** Current device label used to distinguish local settlement vs `"Approved on <Device>"`. */
  readonly currentDeviceLabel?: string | undefined;
  /** Relative time label (e.g. `"waiting 1 min"`, `"2 min ago"`). */
  readonly timeLabel?: string | undefined;
  /** Disable actions while a CAS mutation is in flight. */
  readonly pending?: boolean | undefined;
  /**
   * Submit a CAS decision answer. Resolves to whether it was delivered; the card gives typed text back when it was not,
   * and the caller says why.
   */
  readonly onAnswer?: ((answer: BotDecisionAnswer) => Promise<boolean>) | undefined;
  /** Send a quoted reply to the Bot. Resolves like `onAnswer`. */
  readonly onReply?: ((text: string) => Promise<boolean>) | undefined;
  /** Optional rich body for `setting` cards. */
  readonly settingContent?: ReactNode | undefined;
  /** Bot name used in turn `Error` card copy (decision 0122). */
  readonly botName?: string | undefined;
  /** Open Bot settings at the Bot model section (`Open model settings` on a model `Error` card). */
  readonly onOpenModelSettings?: (() => void) | undefined;
  /** Open Bot settings, where a fresh start ends approvals caused by text from outside (decision 0205). */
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
      return {
        label: card.payload.proposal ? "Proposed Task" : "Question",
        icon: "help-circle-outline",
        tone: card.payload.proposal ? "muted" : "attention",
      };
    case "guardrail":
      return { label: "Guardrail · needs approval", icon: "shield-outline", tone: "attention" };
    case "delivery":
      return { label: "To review", icon: "cube-outline", tone: "attention" };
    case "error":
      return {
        label: "Failed",
        icon: "warning-outline",
        tone: "danger",
      };
    case "setting":
      return { label: "Setting", icon: "options-outline", tone: "muted" };
    case "connector":
      return { label: card.payload.service, icon: "link-outline", tone: "muted" };
  }
}

export function BotDecisionCard({
  card,
  onOpenOutside,
  currentDeviceLabel,
  timeLabel,
  pending = false,
  onAnswer,
  onReply,
  settingContent,
  botName,
  onOpenModelSettings,
  onOpenBotSettings,
  testID = `bot-decision-card-${card.id}`,
}: BotDecisionCardProps) {
  const colors = useThemeColors();
  const [composeMode, setComposeMode] = useState<ComposeMode>(null);
  const [draft, setDraft] = useState("");
  const { review, cause, showFullText, fullTextOpened } = useApprovalReview(card, botName);
  const proposal = card.kind === "question" && card.payload.proposal;
  const origin = (
    <DecisionOrigin
      origin={card.origin}
      onOpenOutside={onOpenOutside}
      testID={`${testID}-origin`}
    />
  );
  const resolvedInfo = formatDecisionResolvedLine(card, currentDeviceLabel);
  const visualState = visualStateOf(card, resolvedInfo.elsewhere);
  const isStale = visualState === "stale";
  // Cards about a task are history: `Review` and `Failed question` cards took their place.
  const isHistory = card.kind === "delivery" || (card.kind === "error" && !isTurnErrorCard(card));
  // A pending `connector` card is `ConnectorCard`; a settled one is a line, however it ended.
  const isLine = isHistory || card.kind === "connector" || !(isStale || visualState === "open");
  const disabled = isStale || pending;
  const meta = kindMetaOf(card, isStale);

  if (isLine) {
    const settled = card.status === "answered";
    const line = settled
      ? resolvedInfo.text
      : [card.payload.title, card.staleReason].filter(Boolean).join(" \u00b7 ");
    return (
      <View
        testID={testID}
        accessibilityLabel={line}
        className="flex-row items-center gap-2 rounded-card border border-line-hair bg-surface-card px-3.5 py-2.5"
      >
        <Icon
          accessible={false}
          name={
            !settled
              ? "ban-outline"
              : visualState === "resolvedElsewhere"
                ? "phone-portrait-outline"
                : "checkmark-circle"
          }
          size={15}
          color={visualState === "resolved" ? colors.statusDone : colors.fgSubtle}
        />
        <View className="min-w-0 flex-1 gap-1">
          <Text numberOfLines={1} className="text-body text-fg-muted">
            {line}
          </Text>
          {origin}
        </View>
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
        <View className="flex-1" />
        {!isStale && timeLabel !== undefined && (
          <Text className="text-label text-fg-subtle">{timeLabel}</Text>
        )}
      </View>

      <Text className={`text-title font-semibold ${isStale ? "text-fg-muted" : "text-fg"}`}>
        {card.payload.title}
      </Text>

      {origin}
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
        onShowFullText={showFullText}
        fullTextOpened={fullTextOpened}
        isStale={isStale}
        disabled={disabled}
        settingContent={settingContent}
        botName={botName}
        onAnswer={onAnswer}
        testID={testID}
      />

      {!proposal && (
        <BotDecisionCardFooter
          card={card}
          review={review}
          turnError={turnError}
          disabled={disabled}
          composeMode={composeMode}
          setComposeMode={setComposeMode}
          draft={draft}
          setDraft={setDraft}
          submitCompose={() => void submitCompose()}
          onAnswer={onAnswer}
          onOpenModelSettings={onOpenModelSettings}
          onOpenBotSettings={cause?.kind === "outside_text" ? onOpenBotSettings : undefined}
          testID={testID}
        />
      )}
    </View>
  );
}
