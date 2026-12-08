// Full-screen mobile Decision card inspection page (board IOSBotChat page=card; Decision 0053).
// Required before approving Guardrail or Delivery cards from mobile Inbox (zero swipe-to-approve).
import type {
  BotDecisionAnswer,
  BotDecisionCardView,
  BotProofMedia,
  GetProofDiffResponse,
} from "@sigo/bots/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { BotDecisionCard, Callout, GlassIconButton } from "../ui/index.ts";
import {
  LivePreviewModal,
  ProofDiffModal,
  ProofMediaModal,
  type ActiveLivePreviewGrant,
} from "./live-preview-sheet.tsx";

function cardHeaderSubtitle(card: BotDecisionCardView): string {
  switch (card.kind) {
    case "delivery":
      return "awaiting review";
    case "guardrail":
      return "guardrail";
    case "error":
      return "failed";
    case "question":
      return "question";
    case "setting":
      return "setting";
  }
}

export function BotDecisionScreen({
  service,
  environmentId,
  botName,
  card,
  moreCount = 0,
  timeLabel,
  pending = false,
  previewBusy = false,
  onClose,
  onAnswer,
  onReply,
  onOpenTerminal,
  onOpenPreview,
  onFetchDiff,
}: {
  readonly service: URL;
  readonly environmentId?: string | undefined;
  readonly botName: string;
  readonly card: BotDecisionCardView;
  readonly moreCount?: number | undefined;
  readonly timeLabel?: string | undefined;
  readonly pending?: boolean | undefined;
  readonly previewBusy?: boolean | undefined;
  readonly onClose: () => void;
  readonly onAnswer: (
    answer: BotDecisionAnswer,
  ) => Promise<{ ok: boolean; reason?: string; answeredBy?: string }>;
  readonly onReply?: ((text: string) => Promise<void>) | undefined;
  readonly onOpenTerminal?: ((ref: TerminalReference) => void) | undefined;
  readonly onOpenPreview?: (
    proofId: string,
    wake: boolean,
  ) => Promise<ActiveLivePreviewGrant | { ok: false; note?: string | undefined }>;
  readonly onFetchDiff?:
    | ((proofId: string, filePath?: string) => Promise<GetProofDiffResponse>)
    | undefined;
}) {
  const colors = useThemeColors();
  const [notice, setNotice] = useState<string | null>(null);
  const [activePreview, setActivePreview] = useState<ActiveLivePreviewGrant | undefined>(undefined);
  const [diffState, setDiffState] = useState<{
    readonly visible: boolean;
    readonly loading: boolean;
    readonly data?: GetProofDiffResponse | undefined;
    readonly initialFilePath?: string | undefined;
    readonly error?: string | undefined;
  }>({ visible: false, loading: false });
  const [mediaState, setMediaState] = useState<
    | { readonly media: readonly BotProofMedia[]; readonly initialMediaId?: string | undefined }
    | undefined
  >(undefined);

  const terminalRef: TerminalReference | undefined =
    card.kind === "guardrail" ||
    card.kind === "delivery" ||
    card.kind === "error" ||
    card.kind === "question"
      ? card.payload.terminalRef
      : undefined;

  async function handleAnswer(answer: BotDecisionAnswer) {
    setNotice(null);
    const result = await onAnswer(answer);
    if (result.ok) {
      onClose();
      return;
    }
    if (result.reason === "already_settled" || result.reason === "conflict") {
      setNotice(
        result.answeredBy
          ? `Already handled on ${result.answeredBy}.`
          : "Already handled on another device.",
      );
    } else if (result.reason === "expired") {
      setNotice("This request has expired.");
    } else {
      setNotice("Could not submit decision. Please try again.");
    }
  }

  async function handlePreview(wake: boolean) {
    if (card.kind !== "delivery" || !card.payload.proofId || !onOpenPreview) return;
    setNotice(null);
    const res = await onOpenPreview(card.payload.proofId, wake);
    if (res.ok) {
      setActivePreview(res);
    } else {
      setNotice(res.note ?? "Live preview is not ready.");
    }
  }

  async function handleFileDiff(filePath?: string) {
    if (card.kind !== "delivery" || !card.payload.proofId || !onFetchDiff) return;
    setDiffState({
      visible: true,
      loading: true,
      ...(filePath !== undefined && { initialFilePath: filePath }),
    });
    try {
      const data = await onFetchDiff(card.payload.proofId, filePath);
      setDiffState({
        visible: true,
        loading: false,
        data,
        ...(filePath !== undefined && { initialFilePath: filePath }),
      });
    } catch {
      setDiffState({
        visible: true,
        loading: false,
        error: "Could not load diff. Please retry.",
      });
    }
  }

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-surface-grouped" testID="bot-decision-screen">
        {/* Top bar matching IOSBotChat page=card */}
        <View
          style={[styles.header, { borderBottomColor: colors.lineHair }]}
          className="flex-row items-center gap-2 px-4 py-2.5"
        >
          <GlassIconButton
            name="close"
            accessibilityLabel="Close"
            testID="bot-decision-screen-close"
            onPress={onClose}
          />
          <View className="min-w-0 flex-1 items-center">
            <Text numberOfLines={1} className="text-body font-semibold text-fg">
              {`${botName} · ${cardHeaderSubtitle(card)}`}
            </Text>
            {moreCount > 0 && (
              <Text className="text-caption text-fg-subtle">
                {`${moreCount} more ${moreCount === 1 ? "needs" : "need"} you`}
              </Text>
            )}
          </View>
          {terminalRef && onOpenTerminal ? (
            <GlassIconButton
              name="terminal-outline"
              accessibilityLabel="Open terminal"
              testID="bot-decision-screen-terminal"
              onPress={() => {
                onClose();
                onOpenTerminal(terminalRef);
              }}
            />
          ) : (
            <View className="w-[44px]" />
          )}
        </View>

        <ScrollView contentContainerClassName="gap-3 p-4 pb-10">
          {notice !== null && (
            <Callout tone="warning" alert testID="bot-decision-screen-notice">
              {notice}
            </Callout>
          )}
          <BotDecisionCard
            card={card}
            currentDeviceLabel={mobileDeviceLabel().name}
            timeLabel={timeLabel}
            pending={pending}
            previewBusy={previewBusy}
            onAnswer={(answer) => void handleAnswer(answer)}
            {...(onReply && { onReply: (text) => void onReply(text) })}
            {...(terminalRef &&
              onOpenTerminal && {
                onOpenTerminal: () => {
                  onClose();
                  onOpenTerminal(terminalRef);
                },
              })}
            {...(card.kind === "delivery" &&
              card.payload.proofId &&
              onOpenPreview && {
                onOpenPreview: () => void handlePreview(false),
                onWakePreview: () => void handlePreview(true),
              })}
            {...(card.kind === "delivery" &&
              card.payload.proofId &&
              onFetchDiff && {
                onOpenFileDiff: (filePath) => void handleFileDiff(filePath),
              })}
            {...(card.kind === "delivery" &&
              card.payload.media &&
              card.payload.media.length > 0 && {
                onOpenMedia: (mediaId) => {
                  if (card.kind === "delivery" && card.payload.media) {
                    setMediaState({ media: card.payload.media, initialMediaId: mediaId });
                  }
                },
              })}
          />
        </ScrollView>

        <LivePreviewModal
          service={service}
          environmentId={environmentId}
          grant={activePreview}
          onClose={() => setActivePreview(undefined)}
        />
        <ProofDiffModal
          visible={diffState.visible}
          loading={diffState.loading}
          data={diffState.data}
          initialFilePath={diffState.initialFilePath}
          error={diffState.error}
          onClose={() => setDiffState({ visible: false, loading: false })}
        />
        <ProofMediaModal
          visible={mediaState !== undefined}
          title={card.payload.title}
          media={mediaState?.media ?? []}
          initialMediaId={mediaState?.initialMediaId}
          onClose={() => setMediaState(undefined)}
        />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  header: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
