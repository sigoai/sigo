import {
  type Accessor,
  cleanup,
  Clipboard,
  computed,
  effect,
  keymap,
  type ListRef,
  signal,
  View,
} from "nsh";
import { SigoChat, SigoProjection, type SidebarInboxSliceVm } from "sigo-native";

import { createChatActions } from "./chat-actions.ts";
import { ChatComposer } from "./ChatComposer.tsx";
import { ChatNotice, type ChatNoticeVm } from "./ChatNotice.tsx";
import { ChatStatusNotice } from "./ChatStatusNotice.tsx";
import { ChatTranscriptList } from "./ChatTranscriptList.tsx";
import {
  buildQueuedRow,
  collectChangedFilesFromRows,
  mapOperationApprovalSlice,
  overrideConfigOption,
} from "./formatters.ts";
import { createChatSessionSlot } from "./session-loop.ts";
import type {
  BackgroundWorkVm,
  ChangedFileVm,
  ChatDetailMode,
  ChatRowVm,
  ComposerAttachmentVm,
  ConversationSnapshotVm,
  LiveActivityVm,
  OperationApprovalVm,
  PermissionPromptVm,
} from "./types.ts";

export interface ChatPaneProps {
  readonly paneId: string;
  readonly terminalId: Accessor<string>;
  readonly active: Accessor<boolean>;
  readonly theme: Accessor<string>;
  readonly fontSizePx: Accessor<number>;
  readonly onSwitchToTerminal: () => void;
  /** File-open callback wired to FilePeek in SIGO-1112. */
  readonly onOpenFile?: (path: string, diffPatch?: string | null) => void;
  /** Optional static snapshot for deterministic NSH component fixtures. */
  readonly fixtureSnapshot?: Accessor<ConversationSnapshotVm | undefined>;
  /** Optional initial detail mode override (`"normal"` default). */
  readonly initialDetailMode?: ChatDetailMode;
  /** Optional initial jumpToLatest pill override for deterministic fixtures. */
  readonly initialJumpToLatest?: boolean;
  /** Optional initial live activity expansion override for deterministic fixtures. */
  readonly initialLiveExpanded?: boolean;
  /** Optional initial action notice for deterministic fixtures. */
  readonly initialNotice?: ChatNoticeVm;
}

/**
 * Native Chat view mounted inside the same pane as `sigo.pane` (`ChatThread.dc.html`,
 * `ChatBlocks.dc.html`, `ChatToolRow.dc.html`, `ChatToolGroup.dc.html`, `ChatComposer.dc.html`,
 * `RequestCard.dc.html`, ADR-0086, ADR-0087, SIGO-1108).
 */
export function ChatPane(props: ChatPaneProps) {
  const liveSnapshot = signal<ConversationSnapshotVm | undefined>(undefined);
  const openError = signal<string | null>(null);
  const fixturePermissionOverride = signal<PermissionPromptVm | null | undefined>(undefined);
  const fixtureApprovalOverride = signal<OperationApprovalVm | null | undefined>(undefined);
  const fixtureConfigOverrides = signal<Readonly<Record<string, string>>>({});
  const draftDismissed = signal(false);

  const draft = signal("");
  const pendingDraftText = signal("");
  const selectedText = signal("");
  const copiedRowId = signal<string | null>(null);
  const copyTimerId = signal<ReturnType<typeof setTimeout> | undefined>(undefined);
  const expandedRowIds = signal<ReadonlySet<string>>(new Set());
  const detailMode = signal<ChatDetailMode>(props.initialDetailMode ?? "normal");
  const liveExpanded = signal(props.initialLiveExpanded ?? false);
  const awayFromBottom = signal(props.initialJumpToLatest ?? false);
  const unreadWhileAway = signal(props.initialJumpToLatest ? 3 : 0);
  const attachments = signal<readonly ComposerAttachmentVm[]>([]);
  const attachmentSeq = signal(0);
  const dismissedBgIds = signal<ReadonlySet<string>>(new Set());
  const listRef = signal<ListRef | undefined>(undefined);

  const sessionSlot = createChatSessionSlot(
    props.paneId,
    (next) => {
      draftDismissed.set(false);
      openError.set(null);
      liveSnapshot.set(next);
    },
    (message) => openError.set(message),
  );

  const actions = createChatActions({
    session: () => sessionSlot.sessionId() ?? props.paneId,
    onSent: () => {
      draft.set("");
      pendingDraftText.set("");
      attachments.set([]);
      awayFromBottom.set(false);
      unreadWhileAway.set(0);
      listRef()?.scrollToEnd({ animated: false });
    },
    // Ahead of anything typed since, on its own line (decision 0119 section 8).
    onHandedBack: (text) =>
      draft.update((typed) => (typed.length > 0 ? `${text}\n${typed}` : text)),
    onOpenTerminal: () => props.onSwitchToTerminal(),
    ...(props.initialNotice !== undefined && { initialNotice: props.initialNotice }),
  });

  const inboxAccessor = signal<Accessor<SidebarInboxSliceVm> | undefined>(undefined);
  if (!props.fixtureSnapshot) {
    void SigoProjection.sidebarInbox()
      .then((acc) => inboxAccessor.set(acc))
      .catch(() => {
        // Headless fixtures without projection runtime safely omit live approvals.
      });
  }

  const snap = computed<ConversationSnapshotVm | undefined>(
    () => props.fixtureSnapshot?.() ?? liveSnapshot(),
  );
  const status = computed(() =>
    openError() !== null ? "error" : (snap()?.status ?? "connecting"),
  );
  const terminalLabel = computed(() => snap()?.terminalLabel ?? "");
  const agentName = computed(() => snap()?.agentName ?? "Claude Code");

  const rows = computed<readonly ChatRowVm[]>(() => {
    const base = snap()?.rows ?? [];
    const queued = snap()?.queuedMessages ?? [];
    return queued.length === 0
      ? base
      : [...base, ...queued.map((q) => buildQueuedRow(q.id, q.text))];
  });

  const activePermission = computed<PermissionPromptVm | null>(() => {
    const override = fixturePermissionOverride();
    return override !== undefined ? override : (snap()?.activePermission ?? null);
  });

  const activeApproval = computed<OperationApprovalVm | null>(() => {
    const override = fixtureApprovalOverride();
    if (override !== undefined) return override;
    const fromSnap = snap()?.activeApproval ?? null;
    if (fromSnap) return fromSnap;
    const inbox = inboxAccessor()?.();
    if (!inbox) return null;
    const tid = props.terminalId();
    const match = inbox.approvals.find(
      (a) => a.terminalId === tid || (tid.length === 0 && a.state === "pending"),
    );
    return match ? mapOperationApprovalSlice(match) : null;
  });

  const activePlan = computed(() => snap()?.activePlan ?? []);
  const backgroundItems = computed<readonly BackgroundWorkVm[]>(() => {
    const dismissed = dismissedBgIds();
    return (snap()?.backgroundItems ?? []).filter((item) => !dismissed.has(item.id));
  });

  const changedFiles = computed<readonly ChangedFileVm[]>(() => {
    const explicit = snap()?.changedFiles;
    if (explicit && explicit.length > 0) return explicit;
    return snap()?.streaming ? [] : collectChangedFilesFromRows(snap()?.rows ?? []);
  });

  const liveActivity = computed<LiveActivityVm | null>(() => {
    const explicit = snap()?.liveActivity;
    if (explicit !== undefined) return explicit;
    if (snap()?.streaming || status() === "sent") {
      return { step: "Thinking", elapsedLabel: "0s", agentCount: 0, calls: [] };
    }
    return null;
  });

  const configOptions = computed(() => {
    const base = snap()?.configOptions ?? [];
    const overrides = fixtureConfigOverrides();
    if (Object.keys(overrides).length === 0) return base;
    return base.map((opt) => {
      const nextVal = overrides[opt.id];
      return nextVal === undefined ? opt : overrideConfigOption(opt, nextVal);
    });
  });

  const commands = computed(() => snap()?.commands ?? []);
  const skills = computed(() => snap()?.skills ?? []);
  const fileCandidates = computed(() => snap()?.fileCandidates ?? []);
  const context = computed(() => snap()?.context ?? null);
  const composerState = computed(() => snap()?.composerState ?? "connecting");
  const draftConflict = computed(() => (draftDismissed() ? null : (snap()?.draftConflict ?? null)));
  const unavailableMessage = computed(() => snap()?.unavailableMessage ?? null);
  const needsTerminalMessage = computed(() => snap()?.needsTerminalMessage ?? null);
  const lastError = computed(() => openError() ?? snap()?.lastError ?? null);
  const streaming = computed(() => snap()?.streaming ?? false);
  const hasOlder = computed(() => snap()?.hasOlder ?? false);
  const loadingOlder = computed(() => snap()?.loadingOlder ?? false);
  const isProblemStatus = computed(() => {
    const s = status();
    return s === "unavailable" || s === "error" || s === "ended";
  });

  if (!props.fixtureSnapshot) {
    effect(() => {
      if (props.active()) sessionSlot.ensure(props.terminalId());
    });
  }

  effect(() => {
    if (!props.active()) return;
    const unbind = keymap.bind(
      "ctrl+o",
      () => detailMode.set(detailMode() === "normal" ? "detailed" : "normal"),
      { when: "always", overFocused: true },
    );
    return () => unbind();
  });

  cleanup(() => {
    const timer = copyTimerId();
    if (timer !== undefined) clearTimeout(timer);
    sessionSlot.dispose();
  });

  const handleToggleExpand = (rowId: string) => {
    expandedRowIds.update((current) => {
      const next = new Set(current);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };

  const handleCopyText = (text: string, _label: string, rowId?: string) => {
    void Clipboard.writeText(text).then(() => {
      if (!rowId) return;
      copiedRowId.set(rowId);
      const prevTimer = copyTimerId();
      if (prevTimer !== undefined) clearTimeout(prevTimer);
      copyTimerId.set(
        setTimeout(() => {
          if (copiedRowId() === rowId) copiedRowId.set(null);
        }, 1500),
      );
    });
  };

  const handleSend = (replaceDraft: boolean) => {
    const text = (replaceDraft ? pendingDraftText() : draft()).trim();
    if (text.length === 0 || actions.sending()) return;
    if (props.fixtureSnapshot) {
      draft.set("");
      pendingDraftText.set("");
      draftDismissed.set(true);
      attachments.set([]);
      return;
    }
    pendingDraftText.set(text);
    actions.send(text, replaceDraft);
  };

  const handleAnswer = (entryId: string, keys: readonly string[], label: string) => {
    if (actions.answering()) return;
    if (props.fixtureSnapshot) {
      const current = activePermission();
      if (current)
        fixturePermissionOverride.set({ ...current, settled: true, settledLabel: label });
      return;
    }
    actions.answer(entryId, keys, label);
  };

  const handleDecideApproval = (requestId: string, decision: "approve" | "decline") => {
    if (actions.answering()) return;
    if (props.fixtureSnapshot) {
      const current = activeApproval();
      if (current) {
        fixtureApprovalOverride.set({
          ...current,
          state: decision === "approve" ? "approved" : "declined",
          decidedBy: "This computer",
        });
      }
      return;
    }
    actions.decideApproval(requestId, decision);
  };

  const handleRetry = () => {
    const sid = sessionSlot.sessionId();
    if (sid) SigoChat.retry(sid);
    else sessionSlot.ensure(props.terminalId());
  };

  return (
    <View testID={`pane-chat-surface-${props.paneId}`} class="flex-1">
      {() => {
        const s = status();
        if (
          s === "unavailable" ||
          s === "error" ||
          s === "ended" ||
          s === "loading" ||
          s === "connecting"
        ) {
          return (
            <ChatStatusNotice
              status={status}
              agentName={agentName}
              terminalLabel={terminalLabel}
              unavailableMessage={unavailableMessage}
              lastError={lastError}
              context={context}
              onInsertPrompt={(prefix) => draft.set(prefix)}
              onRetry={handleRetry}
              onSwitchToTerminal={props.onSwitchToTerminal}
            />
          );
        }

        return (
          <ChatTranscriptList
            paneId={props.paneId}
            rows={rows}
            status={status}
            agentName={agentName}
            terminalLabel={terminalLabel}
            unavailableMessage={unavailableMessage}
            lastError={lastError}
            context={context}
            streaming={streaming}
            loadingOlder={loadingOlder}
            changedFiles={changedFiles}
            liveActivity={liveActivity}
            liveExpanded={liveExpanded}
            expandedRowIds={expandedRowIds}
            detailMode={detailMode}
            copiedRowId={copiedRowId}
            awayFromBottom={awayFromBottom}
            unreadWhileAway={unreadWhileAway}
            onListRef={(node) => listRef.set(node)}
            selectedText={selectedText}
            onSelectionChange={(text) => selectedText.set(text)}
            onLoadOlder={() => {
              const sid = sessionSlot.sessionId();
              if (sid && hasOlder() && !loadingOlder()) void SigoChat.loadOlder(sid);
            }}
            onAwayChange={(away) => {
              if (props.initialJumpToLatest && !away) return;
              if (away !== awayFromBottom()) {
                awayFromBottom.set(away);
                if (!away) unreadWhileAway.set(0);
              }
            }}
            onJumpToLatest={() => {
              awayFromBottom.set(false);
              unreadWhileAway.set(0);
              listRef()?.scrollToEnd({ animated: true });
            }}
            onToggleLiveExpanded={() => liveExpanded.set(!liveExpanded())}
            onToggleExpand={handleToggleExpand}
            onCopyText={handleCopyText}
            onInsertPrompt={(prefix) => draft.set(prefix)}
            onRetry={handleRetry}
            onSwitchToTerminal={props.onSwitchToTerminal}
            {...(props.onOpenFile !== undefined && { onOpenFile: props.onOpenFile })}
          />
        );
      }}

      {() =>
        isProblemStatus() ? (
          <View class="w-full max-w-[720px] self-center">
            <ChatNotice notice={actions.notice} onDismiss={actions.dismissNotice} />
          </View>
        ) : (
          <ChatComposer
            agentName={agentName}
            composerState={composerState}
            streaming={streaming}
            sending={actions.sending}
            answering={actions.answering}
            draft={draft}
            draftConflict={draftConflict}
            needsTerminalMessage={needsTerminalMessage}
            notice={actions.notice}
            activePermission={activePermission}
            activeApproval={activeApproval}
            activePlan={activePlan}
            backgroundItems={backgroundItems}
            configOptions={configOptions}
            commands={commands}
            skills={skills}
            fileCandidates={fileCandidates}
            attachments={attachments}
            detailMode={detailMode}
            onDraftChange={(val) => draft.set(val)}
            onSend={handleSend}
            onDismissDraftConflict={() => {
              draftDismissed.set(true);
              const sid = sessionSlot.sessionId();
              if (sid) SigoChat.clearDraftConflict(sid);
            }}
            onDismissNotice={actions.dismissNotice}
            onStop={actions.stop}
            onAnswerPermission={handleAnswer}
            onDecideApproval={handleDecideApproval}
            onSelectConfig={(configId, value) => {
              if (props.fixtureSnapshot) {
                fixtureConfigOverrides.update((prev) => ({ ...prev, [configId]: value }));
                return;
              }
              actions.setConfig(configId, value);
            }}
            onToggleDetailMode={() =>
              detailMode.set(detailMode() === "normal" ? "detailed" : "normal")
            }
            onAttachImage={() => {
              const nextSeq = attachmentSeq() + 1;
              attachmentSeq.set(nextSeq);
              attachments.update((prev) => [
                ...prev,
                { id: `img-${nextSeq}`, label: `Image ${nextSeq}`, uploading: false },
              ]);
            }}
            onRemoveAttachment={(id) =>
              attachments.update((prev) => prev.filter((item) => item.id !== id))
            }
            onDismissBackground={(id) => dismissedBgIds.update((prev) => new Set([...prev, id]))}
            onOpenTerminal={props.onSwitchToTerminal}
          />
        )
      }
    </View>
  );
}
