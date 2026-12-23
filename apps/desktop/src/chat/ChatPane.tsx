import {
  type Accessor,
  cleanup,
  computed,
  effect,
  keymap,
  type ListRef,
  signal,
  View,
  type Signal,
} from "nsh";
import { SigoChat, type SidebarInboxSliceVm, type TerminalTargetVm } from "sigo-native";

import { bindAnswerKeys } from "../shortcuts/answer-keys.ts";
import { runComponentCommand } from "../shortcuts/command-handlers.ts";
import { nativeSidebarActions } from "../sidebar/sidebar-actions.ts";
import { copyText } from "../ui/index.ts";
import { createChatInbox } from "./chat-inbox.ts";
import { createChatOutbox } from "./chat-outbox.ts";
import { createChatSuggestion } from "./chat-suggestion.ts";
import { createChatUsage } from "./chat-usage.ts";
import { ChatComposer } from "./ChatComposer.tsx";
import { ChatNotice, type ChatNoticeVm } from "./ChatNotice.tsx";
import { ChatStatusNotice } from "./ChatStatusNotice.tsx";
import { ChatTranscriptList } from "./ChatTranscriptList.tsx";
import { buildQueuedRow, collectChangedFilesFromRows, overrideConfigOption } from "./formatters.ts";
import { FINISHED_WORDS, isTerminalOnly, lastTurn, resolveNextStep } from "./next-step.ts";
import { createChatSessionSlot } from "./session-loop.ts";
import type {
  BackgroundWorkVm,
  ChangedFileVm,
  ChatDetailMode,
  ChatRowVm,
  ConversationSnapshotVm,
  LiveActivityVm,
} from "./types.ts";

export interface ChatPaneProps {
  readonly paneId: string;
  readonly terminal: Accessor<TerminalTargetVm>;
  readonly active: Accessor<boolean>;
  /** Whether this pane has the keyboard: number keys answer in one Chat only. */
  readonly focused?: Accessor<boolean>;
  readonly theme: Accessor<string>;
  readonly fontSizePx: Accessor<number>;
  readonly onSwitchToTerminal: () => void;
  /** File-open callback wired to FilePeek in SIGO-1112. */
  readonly onOpenFile?: (path: string, diffPatch?: string | null) => void;
  /** Optional static snapshot for deterministic NSH component fixtures. */
  readonly fixtureSnapshot?: Accessor<ConversationSnapshotVm | undefined>;
  /** What waits on every computer, for fixtures. */
  readonly fixtureInbox?: Accessor<SidebarInboxSliceVm | undefined>;
  /** Gets the words that a fixture would send to the agent. */
  readonly fixtureSend?: (text: string) => void;
  /** Normal or Detailed, when the pane that holds this Chat also changes it from its menu. */
  readonly detailMode?: Signal<ChatDetailMode>;
  /** Optional initial detail mode override (`"normal"` default). */
  readonly initialDetailMode?: ChatDetailMode;
  /** Optional initial jumpToLatest pill override for deterministic fixtures. */
  readonly initialJumpToLatest?: boolean;
  /** Starts as if a question was just answered here, for fixtures. */
  readonly initialAnswered?: boolean;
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
  const fixtureConfigOverrides = signal<Readonly<Record<string, string>>>({});
  const draftDismissed = signal(false);

  const selectedText = signal("");
  const copiedRowId = signal<string | null>(null);
  const copyTimerId = signal<ReturnType<typeof setTimeout> | undefined>(undefined);
  const expandedRowIds = signal<ReadonlySet<string>>(new Set());
  const detailMode =
    props.detailMode ?? signal<ChatDetailMode>(props.initialDetailMode ?? "normal");
  const liveExpanded = signal(props.initialLiveExpanded ?? false);
  const awayFromBottom = signal(props.initialJumpToLatest ?? false);
  const unreadWhileAway = signal(props.initialJumpToLatest ? 3 : 0);
  const dismissedBgIds = signal<ReadonlySet<string>>(new Set());
  const listRef = signal<ListRef | undefined>(undefined);

  const terminalId = () => props.terminal().terminalId;
  const sessionSlot = createChatSessionSlot(
    props.paneId,
    (next) => {
      draftDismissed.set(false);
      openError.set(null);
      liveSnapshot.set(next);
    },
    (message) => openError.set(message),
  );

  const inbox = createChatInbox(
    props.terminal,
    (props.fixtureSnapshot ?? props.fixtureInbox) && (() => props.fixtureInbox?.()),
  );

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

  const outbox = createChatOutbox({
    terminalId,
    snapshot: snap,
    initiallyAnswered: props.initialAnswered ?? false,
    inboxApproval: inbox.approval,
    onArrived: () => {
      draftDismissed.set(true);
      awayFromBottom.set(false);
      unreadWhileAway.set(0);
      listRef()?.scrollToEnd({ animated: false });
    },
    session: () => sessionSlot.sessionId() ?? props.paneId,
    onOpenTerminal: () => props.onSwitchToTerminal(),
    ...(props.initialNotice !== undefined && { initialNotice: props.initialNotice }),
    fixtureSend: props.fixtureSnapshot && ((text) => props.fixtureSend?.(text)),
  });
  const { draft, attachments, permission: activePermission, approval: activeApproval } = outbox;

  const activePlan = computed(() => snap()?.activePlan ?? []);
  const backgroundItems = computed<readonly BackgroundWorkVm[]>(() => {
    const dismissed = dismissedBgIds();
    return (snap()?.backgroundItems ?? []).filter((item) => !dismissed.has(item.id));
  });

  const changedFiles = computed<readonly ChangedFileVm[]>(() => {
    const explicit = snap()?.changedFiles;
    if (explicit && explicit.length > 0) return explicit;
    return snap()?.streaming ? [] : collectChangedFilesFromRows(lastTurn(snap()?.rows ?? []));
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

  const usage = createChatUsage({
    open: props.active,
    agent: () => snap()?.limitsAgent ?? null,
    read: async () => {
      const session = sessionSlot.sessionId();
      return session === undefined ? "null" : SigoChat.readAgentLimits(session);
    },
  });

  const suggestion = createChatSuggestion({
    open: props.active,
    snapshot: snap,
    busy: () => outbox.sending() || activeApproval()?.state === "pending",
    read: () => SigoChat.readSuggestion(sessionSlot.sessionId() ?? props.paneId),
  });

  const nextStep = computed(() =>
    resolveNextStep({
      permission: activePermission(),
      approvalOpen: activeApproval()?.state === "pending",
      ready: composerState() === "ready" && !streaming(),
      changedFiles: changedFiles().length,
      answered: outbox.answered(),
    }),
  );

  if (!props.fixtureSnapshot) {
    effect(() => {
      if (props.active()) sessionSlot.ensure(terminalId());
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
    attachments.dispose();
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
    void copyText(text, "the text").then((copied) => {
      if (!copied || !rowId) return;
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

  const takesKeys = computed(
    () =>
      props.active() &&
      (props.focused?.() ?? true) &&
      draft().length === 0 &&
      attachments.items().length === 0,
  );
  bindAnswerKeys({
    face: () => {
      const permission = activePermission();
      return JSON.stringify([nextStep(), permission?.entryId, permission?.question]);
    },
    enabled: takesKeys,
    onKey: (key) => {
      const index = Number(key) - 1;
      const permission = activePermission();
      const words = FINISHED_WORDS[index];
      if (permission && !permission.settled && !isTerminalOnly(permission)) {
        const option = permission.options[index];
        if (option) outbox.answer(permission.entryId, option.keys, option.label);
      } else if (nextStep() === "finished" && words) outbox.say(words);
    },
  });

  const handleRetry = () => {
    const sid = sessionSlot.sessionId();
    if (sid) SigoChat.retry(sid);
    else sessionSlot.ensure(terminalId());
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
            <ChatNotice notice={outbox.notice} onDismiss={outbox.dismissNotice} />
          </View>
        ) : (
          <ChatComposer
            agentName={agentName}
            composerState={composerState}
            streaming={streaming}
            sending={outbox.sending}
            answering={outbox.answering}
            draft={draft}
            draftConflict={draftConflict}
            needsTerminalMessage={needsTerminalMessage}
            notice={outbox.notice}
            activePermission={activePermission}
            activeApproval={activeApproval}
            activePlan={activePlan}
            backgroundItems={backgroundItems}
            configOptions={configOptions}
            commands={commands}
            skills={skills}
            fileCandidates={fileCandidates}
            attachments={attachments.items}
            detailMode={detailMode}
            usage={usage}
            suggestion={suggestion}
            onDraftChange={(val) => draft.set(val)}
            nextStep={nextStep}
            takesKeys={takesKeys}
            nextName={inbox.nextName}
            onSend={outbox.sendDraft}
            onSay={outbox.say}
            onNext={() => runComponentCommand("next-attention")}
            onHome={nativeSidebarActions.openHome}
            onDismissDraftConflict={() => {
              draftDismissed.set(true);
              const sid = sessionSlot.sessionId();
              if (sid) SigoChat.clearDraftConflict(sid);
            }}
            onDismissNotice={outbox.dismissNotice}
            onStop={outbox.stop}
            onAnswerPermission={outbox.answer}
            onDecideApproval={outbox.decide}
            onSelectConfig={(configId, value) => {
              if (props.fixtureSnapshot) {
                fixtureConfigOverrides.update((prev) => ({ ...prev, [configId]: value }));
                return;
              }
              outbox.setConfig(configId, value);
            }}
            onToggleDetailMode={() =>
              detailMode.set(detailMode() === "normal" ? "detailed" : "normal")
            }
            onAttachImage={attachments.pick}
            onPasteImages={attachments.paste}
            onRemoveAttachment={attachments.remove}
            onDismissBackground={(id) => dismissedBgIds.update((prev) => new Set([...prev, id]))}
            onOpenTerminal={props.onSwitchToTerminal}
          />
        )
      }
    </View>
  );
}
