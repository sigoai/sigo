import {
  type Accessor,
  cleanup,
  Clipboard,
  computed,
  effect,
  List,
  type ListRef,
  signal,
  Text,
  View,
} from "nsh";
import { SigoChat } from "sigo-native";

import { ChatComposer } from "./ChatComposer.tsx";
import { ChatPermissionCard } from "./ChatPermissionCard.tsx";
import { ChatRowView } from "./ChatRowView.tsx";
import { ChatStatusNotice } from "./ChatStatusNotice.tsx";
import { createChatSessionSlot } from "./session-loop.ts";
import { chatFontMetrics, chatTokens } from "./tokens.ts";
import { type ChatRowVm, type ConversationSnapshotVm, type PermissionPromptVm } from "./types.ts";

export interface ChatPaneProps {
  readonly paneId: string;
  readonly terminalId: Accessor<string>;
  readonly active: Accessor<boolean>;
  readonly theme: Accessor<string>;
  readonly fontSizePx: Accessor<number>;
  readonly onSwitchToTerminal: () => void;
  /** Optional static snapshot for deterministic NSH component fixtures. */
  readonly fixtureSnapshot?: Accessor<ConversationSnapshotVm | undefined>;
}

/**
 * Native Chat view mounted inside the same pane as `sigo.pane` (`MainChat.dc.html`,
 * `ChatThread.dc.html`, ADR-0086, ADR-0087).
 *
 * Uses NSH's virtualized `<List>` from day 1 (O(viewport) mount & GC cost) and pulls per-session
 * snapshots via `SigoChat.nextSnapshot(sessionId, afterVersion)` so streaming never re-renders
 * terminal panes.
 */
export function ChatPane(props: ChatPaneProps) {
  const liveSnapshot = signal<ConversationSnapshotVm | undefined>(undefined);
  const openError = signal<string | null>(null);
  const fixturePermissionOverride = signal<PermissionPromptVm | null | undefined>(undefined);
  const fixtureConfigOverrides = signal<Readonly<Record<string, string>>>({});
  const draftDismissed = signal(false);

  const draft = signal("");
  const pendingDraftText = signal("");
  const sending = signal(false);
  const answering = signal(false);
  const selectedText = signal("");
  const copiedFeedback = signal("");
  const expandedRowIds = signal<ReadonlySet<string>>(new Set());
  const listRef = signal<ListRef | undefined>(undefined);

  const sessionSlot = createChatSessionSlot(
    props.paneId,
    (next) => {
      draftDismissed.set(false);
      openError.set(null);
      liveSnapshot.set(next);
    },
    (message) => {
      openError.set(message);
    },
  );

  const snap = computed<ConversationSnapshotVm | undefined>(
    () => props.fixtureSnapshot?.() ?? liveSnapshot(),
  );
  const status = computed(() => {
    if (openError() !== null) return "error";
    return snap()?.status ?? "connecting";
  });
  const terminalLabel = computed(() => snap()?.terminalLabel ?? "");
  const agentName = computed(() => snap()?.agentName ?? "Claude Code");
  const rows = computed<readonly ChatRowVm[]>(() => snap()?.rows ?? []);
  const activePermission = computed<PermissionPromptVm | null>(() => {
    const override = fixturePermissionOverride();
    if (override !== undefined) return override;
    return snap()?.activePermission ?? null;
  });
  const activePlan = computed(() => snap()?.activePlan ?? []);
  const configOptions = computed(() => {
    const base = snap()?.configOptions ?? [];
    const overrides = fixtureConfigOverrides();
    if (Object.keys(overrides).length === 0) return base;
    return base.map((opt) => {
      const nextVal = overrides[opt.id];
      if (nextVal === undefined) return opt;
      const match = opt.choices.find((c) => c.value === nextVal);
      return {
        id: opt.id,
        name: opt.name,
        category: opt.category,
        value: nextVal,
        label: match?.name ?? nextVal,
        note: opt.note,
        more: opt.more,
        choices: opt.choices,
      };
    });
  });
  const composerState = computed(() => snap()?.composerState ?? "connecting");
  const draftConflict = computed(() => (draftDismissed() ? null : (snap()?.draftConflict ?? null)));
  const unavailableMessage = computed(() => snap()?.unavailableMessage ?? null);
  const needsTerminalMessage = computed(() => snap()?.needsTerminalMessage ?? null);
  const lastError = computed(() => openError() ?? snap()?.lastError ?? null);
  const streaming = computed(() => snap()?.streaming ?? false);
  const hasOlder = computed(() => snap()?.hasOlder ?? false);
  const loadingOlder = computed(() => snap()?.loadingOlder ?? false);

  const tokens = computed(() => chatTokens(props.theme()));
  const fonts = computed(() => chatFontMetrics(props.fontSizePx()));

  if (!props.fixtureSnapshot) {
    effect(() => {
      if (props.active()) {
        sessionSlot.ensure(props.terminalId());
      }
    });
  }

  cleanup(() => {
    sessionSlot.dispose();
  });

  const handleToggleExpand = (rowId: string) => {
    expandedRowIds.update((current) => {
      const next = new Set(current);
      if (next.has(rowId)) {
        next.delete(rowId);
      } else {
        next.add(rowId);
      }
      return next;
    });
  };

  const handleCopyText = (text: string, label: string) => {
    void (async () => {
      await Clipboard.writeText(text);
      copiedFeedback.set(`Copied ${label}`);
    })();
  };

  const handleSend = (replaceDraft: boolean) => {
    const text = (replaceDraft ? pendingDraftText() : draft()).trim();
    if (text.length === 0 || sending()) return;
    if (props.fixtureSnapshot) {
      draft.set("");
      pendingDraftText.set("");
      draftDismissed.set(true);
      return;
    }
    const sid = sessionSlot.sessionId();
    if (!sid) return;
    sending.set(true);
    pendingDraftText.set(text);
    void (async () => {
      try {
        const raw = await SigoChat.sendMessage(sid, text, replaceDraft);
        if (raw.trim() === '"sent"') {
          draft.set("");
          pendingDraftText.set("");
          listRef()?.scrollToEnd({ animated: false });
        }
      } finally {
        sending.set(false);
      }
    })();
  };

  const handleAnswer = (entryId: string, keys: readonly string[], label: string) => {
    if (answering()) return;
    if (props.fixtureSnapshot) {
      const current = activePermission();
      if (current) {
        fixturePermissionOverride.set({ ...current, settled: true, settledLabel: label });
      }
      return;
    }
    const sid = sessionSlot.sessionId();
    if (!sid) return;
    answering.set(true);
    void (async () => {
      try {
        await SigoChat.answerPermission(sid, entryId, JSON.stringify(keys), label);
      } finally {
        answering.set(false);
      }
    })();
  };

  const handleStop = () => {
    const sid = sessionSlot.sessionId();
    if (sid) {
      void SigoChat.stopTurn(sid);
    }
  };

  const handleLoadOlder = () => {
    const sid = sessionSlot.sessionId();
    if (sid && hasOlder() && !loadingOlder()) {
      void SigoChat.loadOlder(sid);
    }
  };

  const handleSelectConfig = (configId: string, value: string) => {
    if (props.fixtureSnapshot) {
      fixtureConfigOverrides.update((prev) => ({ ...prev, [configId]: value }));
      return;
    }
    const sid = sessionSlot.sessionId();
    if (sid) {
      void SigoChat.setConfig(sid, configId, value);
    }
  };

  const handleDismissDraftConflict = () => {
    draftDismissed.set(true);
    const sid = sessionSlot.sessionId();
    if (sid) {
      SigoChat.clearDraftConflict(sid);
    }
  };

  const handleRetry = () => {
    const sid = sessionSlot.sessionId();
    if (sid) {
      SigoChat.retry(sid);
    } else {
      sessionSlot.ensure(props.terminalId());
    }
  };

  return (
    <View
      testID={`pane-chat-surface-${props.paneId}`}
      class="flex-1"
      style={{ backgroundColor: tokens().surfaceGround }}
    >
      {() => {
        const sel = selectedText();
        const feedback = copiedFeedback();
        if (sel.length === 0 && feedback.length === 0) return null;
        const t = tokens();
        const f = fonts();
        return (
          <View
            testID="chat-selection-bar"
            class="flex-row items-center justify-end gap-2 px-3 py-1"
            style={{
              backgroundColor: t.surfaceCard,
              borderBottomWidth: 1,
              borderColor: t.lineHair,
            }}
          >
            {sel.length > 0 ? (
              <View
                testID="chat-copy-selection"
                role="button"
                class="rounded px-2 py-0.5"
                style={{ backgroundColor: t.fillPrimary, borderRadius: t.radiusRow }}
                onPress={() => handleCopyText(sel, "selection")}
              >
                <Text style={{ color: t.fgOnPrimary, fontSize: f.captionPx }}>
                  {`Copy selection (${sel.length})`}
                </Text>
              </View>
            ) : null}
            {feedback.length > 0 ? (
              <Text
                testID="chat-copied-feedback"
                style={{ color: t.statusDone, fontSize: f.captionPx }}
              >
                {feedback}
              </Text>
            ) : null}
          </View>
        );
      }}

      {() => {
        const currentStatus = status();
        if (
          currentStatus === "unavailable" ||
          currentStatus === "error" ||
          currentStatus === "ended"
        ) {
          return (
            <ChatStatusNotice
              status={status}
              agentName={agentName}
              terminalLabel={terminalLabel}
              unavailableMessage={unavailableMessage}
              lastError={lastError}
              tokens={tokens}
              fonts={fonts}
              onRetry={handleRetry}
              onSwitchToTerminal={props.onSwitchToTerminal}
            />
          );
        }

        const t = tokens();
        const f = fonts();
        return (
          <View class="flex-1" selectable onSelectionChange={({ text }) => selectedText.set(text)}>
            <List
              ref={(node) => {
                listRef.set(node);
              }}
              testID={`chat-list-${props.paneId}`}
              each={rows()}
              keyExtractor={(row) => row.id}
              estimatedItemSize={72}
              initialScrollAtEnd
              onLoadMoreAtStart={handleLoadOlder}
              style={{ flex: 1 }}
              header={() =>
                loadingOlder() ? (
                  <View testID="chat-loading-older" class="items-center py-2">
                    <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>
                      Loading earlier messages
                    </Text>
                  </View>
                ) : null
              }
              empty={() => (
                <ChatStatusNotice
                  status={status}
                  agentName={agentName}
                  terminalLabel={terminalLabel}
                  unavailableMessage={unavailableMessage}
                  lastError={lastError}
                  tokens={tokens}
                  fonts={fonts}
                  onRetry={handleRetry}
                  onSwitchToTerminal={props.onSwitchToTerminal}
                />
              )}
            >
              {(row) => (
                <ChatRowView
                  row={row}
                  tokens={tokens}
                  fonts={fonts}
                  expandedIds={expandedRowIds}
                  onToggleExpand={handleToggleExpand}
                  onCopyText={handleCopyText}
                />
              )}
            </List>
          </View>
        );
      }}

      <ChatPermissionCard
        permission={activePermission}
        answering={answering}
        tokens={tokens}
        fonts={fonts}
        onAnswer={handleAnswer}
        onOpenTerminal={props.onSwitchToTerminal}
      />

      {() => {
        const s = status();
        if (s === "unavailable" || s === "error" || s === "ended") return null;
        return (
          <ChatComposer
            agentName={agentName}
            composerState={composerState}
            streaming={streaming}
            sending={sending}
            draft={draft}
            draftConflict={draftConflict}
            needsTerminalMessage={needsTerminalMessage}
            activePlan={activePlan}
            configOptions={configOptions}
            tokens={tokens}
            fonts={fonts}
            onDraftChange={(val) => draft.set(val)}
            onSend={handleSend}
            onDismissDraftConflict={handleDismissDraftConflict}
            onStop={handleStop}
            onSelectConfig={handleSelectConfig}
            onOpenTerminal={props.onSwitchToTerminal}
          />
        );
      }}
    </View>
  );
}
