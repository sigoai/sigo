// Full-screen mobile Decision card inspection page (board IOSBotChat page=card; Decision 0053) under a pinned
// native bar (decision 0126).
// Required before approving Guardrail or Delivery cards from mobile Inbox (zero swipe-to-approve).
import type {
  BotDecisionAnswer,
  BotDecisionCardView,
  BotProofMedia,
  GetProofDiffResponse,
} from "@sigo/bots/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useState, type ComponentProps } from "react";
import { ScrollView, Text, View } from "react-native";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { backItem } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { ScreenModal } from "../page-header/screen-modal.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { BotDecisionCard, Callout } from "../ui/index.ts";
import { DECISION_NOT_SENT, PREVIEW_NOT_OPENED, REPLY_NOT_SENT } from "./bot-delivery-copy.ts";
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
  backTitle = "Inbox",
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
  /** Title of the root page the decision was opened from; labels the leading back item. */
  readonly backTitle?: string | undefined;
  readonly onClose: () => void;
  readonly onAnswer: (
    answer: BotDecisionAnswer,
  ) => Promise<{ ok: boolean; reason?: string; detail?: string | undefined; answeredBy?: string }>;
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
  const { scrolled, scrollProps } = usePageScrolled();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{
    readonly tone: ComponentProps<typeof Callout>["tone"];
    readonly text: string;
  } | null>(null);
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

  const rawTerminalRef =
    card.kind === "guardrail" ||
    card.kind === "delivery" ||
    card.kind === "error" ||
    card.kind === "question"
      ? card.payload.terminalRef
      : undefined;
  const terminalRef: TerminalReference | undefined = rawTerminalRef
    ? {
        environmentId: rawTerminalRef.environmentId,
        coreId: rawTerminalRef.coreId,
        terminalId: rawTerminalRef.address,
      }
    : undefined;

  function warn(text: string) {
    setNotice({ tone: "warning", text });
  }

  async function handleAnswer(answer: BotDecisionAnswer): Promise<boolean> {
    setNotice(null);
    setBusy(true);
    try {
      const result = await onAnswer(answer);
      if (result.ok) {
        onClose();
        return true;
      }
      if (result.reason === "already_settled" || result.reason === "conflict") {
        warn(
          result.answeredBy
            ? `Already handled on ${result.answeredBy}.`
            : "Already handled on another device.",
        );
      } else if (result.reason === "expired") {
        warn("This request has expired.");
      } else {
        warn(result.detail ?? "Could not submit decision. Please try again.");
      }
    } catch {
      warn(DECISION_NOT_SENT);
    } finally {
      setBusy(false);
    }
    return false;
  }

  async function handleReply(send: (text: string) => Promise<void>, text: string) {
    setNotice(null);
    setBusy(true);
    try {
      await send(text);
      setNotice({ tone: "accent", text: `Reply sent to ${botName}.` });
      return true;
    } catch {
      warn(REPLY_NOT_SENT);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handlePreview(wake: boolean) {
    if (card.kind !== "delivery" || !card.payload.proofId || !onOpenPreview) return;
    setNotice(null);
    try {
      const res = await onOpenPreview(card.payload.proofId, wake);
      if (res.ok) setActivePreview(res);
      else warn(res.note ?? "Live preview is not ready.");
    } catch {
      warn(PREVIEW_NOT_OPENED);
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

  const title = `${botName} · ${cardHeaderSubtitle(card)}`;
  const openTerminal =
    terminalRef && onOpenTerminal
      ? () => {
          onClose();
          onOpenTerminal(terminalRef);
        }
      : undefined;

  return (
    <ScreenModal
      screenId="bot-decision-modal"
      presentation="fullScreenModal"
      gestureEnabled={false}
      onDismiss={onClose}
    >
      {/* Pinned standard native bar (IOSBotChat page=card, decision 0126). Presented as a full-screen ScreenStack
          modal, so the source root's back button is a leading bar item that closes the modal. */}
      <PageStack
        header={{
          title,
          left: [backItem({ title: backTitle, onPress: onClose }, "bot-decision-screen-close")],
          ...(openTerminal && {
            right: [
              {
                kind: "button" as const,
                icon: "terminal-outline" as const,
                accessibilityLabel: "Open terminal",
                testID: "bot-decision-screen-terminal",
                onPress: openTerminal,
              },
            ],
          }),
          titleView: (
            <View className="items-center">
              <Text numberOfLines={1} className="text-body font-semibold text-fg">
                {title}
              </Text>
              {moreCount > 0 && (
                <Text className="text-caption text-fg-subtle">
                  {`${moreCount} more ${moreCount === 1 ? "needs" : "need"} you`}
                </Text>
              )}
            </View>
          ),
          scrolled,
        }}
      >
        <ScrollView
          testID="bot-decision-screen"
          className="flex-1 bg-surface-grouped"
          {...scrollProps}
          contentContainerClassName="gap-3 p-4 pb-10"
        >
          {notice !== null && (
            <Callout tone={notice.tone} alert testID="bot-decision-screen-notice">
              {notice.text}
            </Callout>
          )}
          <BotDecisionCard
            card={card}
            currentDeviceLabel={mobileDeviceLabel().name}
            timeLabel={timeLabel}
            pending={pending || busy}
            previewBusy={previewBusy}
            onAnswer={handleAnswer}
            {...(onReply && { onReply: (text) => handleReply(onReply, text) })}
            {...(openTerminal && { onOpenTerminal: openTerminal })}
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
      </PageStack>
    </ScreenModal>
  );
}
