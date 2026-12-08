import {
  answerDecisionCard,
  correctDelegatedAnswer,
  deleteBot,
  getBot,
  getProofDiff,
  markBotRead,
  openLivePreview,
  replyDecisionCard,
  saveBotDocument,
  sendBotMessage,
  streamBots,
  updateBot,
  updateBotPolicy,
  wakeLivePreview,
} from "@sigo/bots/client";
import type {
  BotDecisionAnswer,
  BotDocumentKind,
  BotReadArchivePageRef,
  GetProofDiffResponse,
  OpenLivePreviewResponse,
  UpdateBotPolicyRequest,
  UpdateBotRequest,
} from "@sigo/bots/contract";
import {
  applyBotConversationEvent,
  initialBotConversationViewState,
  type BotConversationViewState,
} from "@sigo/bots/headless";
import { randomUUID } from "expo-crypto";
import { useEffect, useState } from "react";

import { createMobileBotTransport } from "../environment-api.ts";
import { mobileDeviceLabel } from "../environment/device-label.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import {
  fetchMobileDecryptedArchivePage,
  fetchMobileDecryptedPresence,
  fetchMobileDecryptedReadSnapshot,
  syncMobileSnapshotKey,
} from "./cloud-snapshots.ts";

export interface BotConversationActions {
  readonly state: BotConversationViewState;
  readonly loading: boolean;
  readonly error: string | null;
  readonly sending: boolean;
  readonly answeringCardId: string | null;
  readonly previewBusy: boolean;
  readonly readOnlySource?: "live" | "snapshot" | undefined;
  readonly queuedEvents?: number | undefined;
  readonly quotaExhausted?: boolean | undefined;
  readonly hasEarlierMessages?: boolean | undefined;
  readonly loadingEarlier?: boolean | undefined;
  readonly loadEarlierMessages?: (() => Promise<void>) | undefined;
  readonly sendMessage: (text: string) => Promise<void>;
  readonly answerCard: (
    cardId: string,
    expectedVersion: number,
    answer: BotDecisionAnswer,
  ) => Promise<Awaited<ReturnType<typeof answerDecisionCard>>>;
  readonly replyCard: (cardId: string, text: string) => Promise<void>;
  readonly correctDelegated: (delegatedAnswerId: string, correction: string) => Promise<void>;
  readonly updateBotAction: (action: UpdateBotRequest["action"], name?: string) => Promise<void>;
  readonly updatePolicy: (input: Omit<UpdateBotPolicyRequest, "botId">) => Promise<void>;
  readonly saveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
  readonly removeBot: () => Promise<void>;
  readonly openPreview: (proofId: string, wake?: boolean) => Promise<OpenLivePreviewResponse>;
  readonly fetchDiff: (proofId: string, filePath?: string) => Promise<GetProofDiffResponse>;
}

/**
 * Live streaming + zero-wake mobile BotConversation hook backed by `@sigo/bots/client` (`streamBots`),
 * `@sigo/bots/headless`, and E2E-encrypted R2 read snapshots / cold-archive pages when offline, hibernated, or quota-exhausted.
 */
export function useBotConversation({
  service,
  environmentId,
  botId,
  active,
  avoidWake = false,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly active: boolean;
  readonly avoidWake?: boolean | undefined;
}): BotConversationActions {
  const [state, setState] = useState<BotConversationViewState>(() =>
    initialBotConversationViewState(),
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [answeringCardId, setAnsweringCardId] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [readOnlySource, setReadOnlySource] = useState<"live" | "snapshot">(
    avoidWake ? "snapshot" : "live",
  );
  const [queuedEvents, setQueuedEvents] = useState(0);
  const [quotaExhausted, setQuotaExhausted] = useState(false);
  const [archivePages, setArchivePages] = useState<readonly BotReadArchivePageRef[]>([]);
  const [loadedPageIds, setLoadedPageIds] = useState<readonly string[]>([]);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  const transport = createMobileBotTransport(relayConnectionFor(service, environmentId));

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const effectTransport = createMobileBotTransport(relayConnectionFor(service, environmentId));

    async function loadZeroWakeSnapshot(): Promise<boolean> {
      try {
        const [snap, presence] = await Promise.all([
          fetchMobileDecryptedReadSnapshot(service, environmentId, botId),
          fetchMobileDecryptedPresence(service, environmentId),
        ]);
        if (controller.signal.aborted || !snap) return false;
        setState(
          initialBotConversationViewState({
            bot: snap.bot,
            items: snap.items,
            documents: snap.documents,
            tasks: snap.tasks,
            decisionCards: snap.decisionCards,
            delegatedAnswers: snap.delegatedAnswers,
            proofs: snap.proofs,
            activeTurn: null,
          }),
        );
        setReadOnlySource("snapshot");
        setArchivePages(snap.archivePages);
        setLoadedPageIds([]);
        setQueuedEvents(presence?.queuedCount ?? 0);
        setQuotaExhausted(
          Boolean(presence?.quotaExhausted) || snap.bot.status === "quota_exhausted",
        );
        setLoading(false);
        setError(null);
        return true;
      } catch {
        return false;
      }
    }

    async function connectLoop() {
      if (avoidWake) {
        const loaded = await loadZeroWakeSnapshot();
        if (!loaded && !controller.signal.aborted) {
          setError("Offline snapshot unavailable.");
          setLoading(false);
        }
        return;
      }

      let attempt = 0;
      while (!controller.signal.aborted) {
        try {
          if (attempt === 0) {
            const initial = await getBot(effectTransport, botId, controller.signal);
            if (!controller.signal.aborted) {
              setState(initialBotConversationViewState(initial));
              setReadOnlySource("live");
              setArchivePages([]);
              setLoadedPageIds([]);
              setQuotaExhausted(initial.bot.status === "quota_exhausted");
              setLoading(false);
              setError(null);
              void syncMobileSnapshotKey(environmentId, effectTransport);
            }
          }
          await streamBots(effectTransport, {
            botId,
            signal: controller.signal,
            onEvent: (event) => {
              if (controller.signal.aborted) return;
              setState((current) => applyBotConversationEvent(current, botId, event));
              setReadOnlySource("live");
              setLoading(false);
              setError(null);
            },
          });
          attempt = 0;
        } catch {
          if (controller.signal.aborted) break;
          attempt += 1;
          const loadedSnap = await loadZeroWakeSnapshot();
          if (!loadedSnap && !controller.signal.aborted) {
            setError("Connection paused. Reconnecting…");
            setLoading(false);
          }
          const delayMs = Math.min(8000, 1000 * attempt);
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, delayMs);
            controller.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
        }
      }
    }

    void connectLoop();
    return () => {
      controller.abort();
    };
  }, [service, environmentId, botId, active, avoidWake]);

  // Mark conversation read whenever new messages arrive while visible (skip on zero-wake snapshot reads).
  const hasBot = state.bot !== undefined;
  const latestSeq = state.bot?.lastMessageSeq ?? 0;
  const readSeq = state.bot?.readSeq ?? 0;
  useEffect(() => {
    if (!active || !hasBot || readOnlySource === "snapshot" || avoidWake || latestSeq <= readSeq) {
      return;
    }
    const readTransport = createMobileBotTransport(relayConnectionFor(service, environmentId));
    void markBotRead(readTransport, botId, latestSeq, AbortSignal.timeout(10_000)).catch(
      () => undefined,
    );
  }, [
    active,
    hasBot,
    readOnlySource,
    avoidWake,
    service,
    environmentId,
    botId,
    latestSeq,
    readSeq,
  ]);

  const unloadedPages = archivePages.filter((page) => !loadedPageIds.includes(page.pageId));

  async function loadEarlierMessages(): Promise<void> {
    if (loadingEarlier || unloadedPages.length === 0) return;
    const nextPage = unloadedPages[unloadedPages.length - 1]!;
    setLoadingEarlier(true);
    try {
      const decrypted = await fetchMobileDecryptedArchivePage(
        service,
        environmentId,
        botId,
        nextPage.pageId,
      );
      if (!decrypted) return;
      setLoadedPageIds((prev) => [...prev, nextPage.pageId]);
      setState((current) => {
        const existingIds = new Set(current.items.map((item) => item.id));
        const merged = [
          ...decrypted.items.filter((item) => !existingIds.has(item.id)),
          ...current.items,
        ].sort((a, b) => a.seq - b.seq);
        return { ...current, items: merged };
      });
    } finally {
      setLoadingEarlier(false);
    }
  }

  return {
    state,
    loading,
    error,
    sending,
    answeringCardId,
    previewBusy,
    readOnlySource,
    queuedEvents,
    quotaExhausted,
    hasEarlierMessages: unloadedPages.length > 0,
    loadingEarlier,
    loadEarlierMessages,
    async sendMessage(text) {
      const trimmed = text.trim();
      if (!trimmed) return;
      setSending(true);
      try {
        const res = await sendBotMessage(
          transport,
          { botId, text: trimmed, operationId: randomUUID() },
          AbortSignal.timeout(25_000),
        );
        setState((current) => ({
          ...current,
          bot: res.bot,
          items: current.items.some((item) => item.seq === res.userItem.seq)
            ? current.items
            : [...current.items, res.userItem].sort((a, b) => a.seq - b.seq),
        }));
      } finally {
        setSending(false);
      }
    },
    async answerCard(cardId, expectedVersion, answer) {
      setAnsweringCardId(cardId);
      try {
        return await answerDecisionCard(
          transport,
          {
            botId,
            cardId,
            expectedVersion,
            answer,
            deviceLabel: mobileDeviceLabel().name,
          },
          AbortSignal.timeout(25_000),
        );
      } finally {
        setAnsweringCardId(null);
      }
    },
    async replyCard(cardId, text) {
      await replyDecisionCard(
        transport,
        { botId, cardId, text: text.trim(), operationId: randomUUID() },
        AbortSignal.timeout(25_000),
      );
    },
    async correctDelegated(delegatedAnswerId, correction) {
      const result = await correctDelegatedAnswer(
        transport,
        { botId, delegatedAnswerId, correction: correction.trim() },
        AbortSignal.timeout(25_000),
      );
      setState((current) => ({
        ...current,
        bot: result.bot,
        delegatedAnswers: current.delegatedAnswers.map((entry) =>
          entry.id === result.delegatedAnswer.id ? result.delegatedAnswer : entry,
        ),
      }));
    },
    async updateBotAction(action, name) {
      const res = await updateBot(
        transport,
        { botId, action, ...(name !== undefined && { name }) },
        AbortSignal.timeout(20_000),
      );
      setState((current) => ({ ...current, bot: res.bot }));
    },
    async updatePolicy(input) {
      const res = await updateBotPolicy(
        transport,
        { botId, ...input },
        AbortSignal.timeout(20_000),
      );
      setState((current) => ({ ...current, bot: res.bot }));
    },
    async saveDocument(kind, content) {
      const res = await saveBotDocument(
        transport,
        botId,
        kind,
        content,
        AbortSignal.timeout(20_000),
      );
      setState((current) => ({
        ...current,
        bot: res.bot,
        documents: current.documents.map((doc) =>
          doc.kind === res.document.kind ? res.document : doc,
        ),
      }));
    },
    async removeBot() {
      await deleteBot(transport, botId, AbortSignal.timeout(20_000));
      setState((current) => ({ ...current, deleted: true }));
    },
    async openPreview(proofId, wake = false) {
      setPreviewBusy(true);
      try {
        return wake
          ? await wakeLivePreview(transport, botId, proofId, AbortSignal.timeout(30_000))
          : await openLivePreview(transport, { botId, proofId }, AbortSignal.timeout(25_000));
      } finally {
        setPreviewBusy(false);
      }
    },
    async fetchDiff(proofId, filePath) {
      return getProofDiff(
        transport,
        { botId, proofId, ...(filePath !== undefined && { filePath }) },
        AbortSignal.timeout(25_000),
      );
    },
  };
}
