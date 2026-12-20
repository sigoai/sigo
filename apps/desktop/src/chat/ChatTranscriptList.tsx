import { type Accessor, List, type ListRef, Text, View } from "nsh";

import { Icon } from "../ui/index.ts";
import { ChatRowView } from "./ChatRowView.tsx";
import { ChatStatusNotice } from "./ChatStatusNotice.tsx";
import { ChatLiveActivityRow, ChatTurnChangesCard } from "./ChatTurnBlocks.tsx";
import type {
  ChangedFileVm,
  ChatContextVm,
  ChatDetailMode,
  ChatRowVm,
  LiveActivityVm,
} from "./types.ts";

export interface ChatTranscriptListProps {
  readonly paneId: string;
  readonly rows: Accessor<readonly ChatRowVm[]>;
  readonly status: Accessor<string>;
  readonly agentName: Accessor<string>;
  readonly terminalLabel: Accessor<string>;
  readonly unavailableMessage: Accessor<string | null>;
  readonly lastError: Accessor<string | null>;
  readonly context: Accessor<ChatContextVm | null>;
  readonly streaming: Accessor<boolean>;
  readonly loadingOlder: Accessor<boolean>;
  readonly changedFiles: Accessor<readonly ChangedFileVm[]>;
  readonly liveActivity: Accessor<LiveActivityVm | null>;
  readonly liveExpanded: Accessor<boolean>;
  readonly expandedRowIds: Accessor<ReadonlySet<string>>;
  readonly detailMode: Accessor<ChatDetailMode>;
  readonly copiedRowId: Accessor<string | null>;
  readonly awayFromBottom: Accessor<boolean>;
  readonly unreadWhileAway: Accessor<number>;
  readonly onListRef: (ref: ListRef) => void;
  readonly onSelectionChange: (text: string) => void;
  readonly selectedText?: Accessor<string>;
  readonly onLoadOlder: () => void;
  readonly onAwayChange: (away: boolean) => void;
  readonly onJumpToLatest: () => void;
  readonly onToggleLiveExpanded: () => void;
  readonly onToggleExpand: (rowId: string) => void;
  readonly onCopyText: (text: string, label: string, rowId?: string) => void;
  readonly onInsertPrompt: (prefix: "/" | "@") => void;
  readonly onRetry: () => void;
  readonly onSwitchToTerminal: () => void;
  readonly onOpenFile?: (path: string, diffPatch?: string | null) => void;
}

/**
 * Virtualized `<List>` transcript viewport with `loadingOlder` header, `ChatTurnChangesCard` +
 * `ChatLiveActivityRow` footer, and centered floating `jumpToLatest` capsule.
 */
export function ChatTranscriptList(props: ChatTranscriptListProps) {
  return (
    <View
      class="relative flex-1"
      selectable
      onSelectionChange={({ text }) => props.onSelectionChange(text)}
    >
      {() => {
        const sel = props.selectedText?.() ?? "";
        if (sel.length === 0) return null;
        return (
          <View
            testID="chat-selection-bar"
            class="flex-row items-center justify-end gap-2 px-3 py-1 bg-surface-card border-b border-line-hair"
          >
            <View
              testID="chat-copy-selection"
              role="button"
              accessibilityLabel={`Copy selection (${sel.length} characters)`}
              class="rounded-(--radius-row) bg-fill-primary px-2 py-0.5 cursor-default"
              onPress={() => props.onCopyText(sel, "selection")}
            >
              <Text class="text-(--text-caption) text-fg-on-primary">
                {`Copy selection (${sel.length})`}
              </Text>
            </View>
          </View>
        );
      }}
      <List
        ref={props.onListRef}
        testID={`chat-list-${props.paneId}`}
        each={props.rows()}
        keyExtractor={(row) => row.id}
        estimatedItemSize={76}
        initialScrollAtEnd
        onLoadMoreAtStart={props.onLoadOlder}
        onScroll={({ offset, contentSize, size }) => {
          props.onAwayChange(contentSize.height - (offset.y + size.height) > 80);
        }}
        style={{ flex: 1 }}
        header={() =>
          props.loadingOlder() ? (
            <View
              testID="chat-loading-older"
              role="status"
              class="h-[28px] flex-row items-center justify-center gap-1.5"
            >
              <Icon name="loader-2" size="xs" tone="subtle" />
              <Text class="text-(--text-caption) text-fg-subtle">Loading earlier messages</Text>
            </View>
          ) : null
        }
        footer={() => (
          <View class="gap-2 pb-2">
            {props.changedFiles().length > 0 && !props.streaming() ? (
              <View class="w-full max-w-[720px] self-center px-5 pt-1">
                <ChatTurnChangesCard
                  files={props.changedFiles}
                  {...(props.onOpenFile !== undefined && { onOpenFile: props.onOpenFile })}
                />
              </View>
            ) : null}
            <ChatLiveActivityRow
              activity={props.liveActivity}
              expanded={props.liveExpanded}
              onToggle={props.onToggleLiveExpanded}
            />
          </View>
        )}
        empty={() => (
          <ChatStatusNotice
            status={props.status}
            agentName={props.agentName}
            terminalLabel={props.terminalLabel}
            unavailableMessage={props.unavailableMessage}
            lastError={props.lastError}
            context={props.context}
            onInsertPrompt={props.onInsertPrompt}
            onRetry={props.onRetry}
            onSwitchToTerminal={props.onSwitchToTerminal}
          />
        )}
      >
        {(row) => (
          <ChatRowView
            row={row}
            expandedIds={props.expandedRowIds}
            detailMode={props.detailMode}
            copiedRowId={props.copiedRowId}
            onToggleExpand={props.onToggleExpand}
            onCopyText={props.onCopyText}
            {...(props.onOpenFile !== undefined && { onOpenFile: props.onOpenFile })}
          />
        )}
      </List>

      {() =>
        props.awayFromBottom() ? (
          <View class="absolute left-0 right-0 bottom-2.5 items-center pointer-events-none">
            <View
              testID="chat-jump-to-latest"
              role="button"
              accessibilityLabel="Jump to latest messages"
              class="h-[28px] flex-row items-center gap-1.5 rounded-(--radius-capsule) bg-surface-popover border border-line-hair px-3 hover:bg-fill-hover cursor-default pointer-events-auto"
              onPress={props.onJumpToLatest}
            >
              <Icon name="arrow-down" size="xs" tone="default" />
              <Text class="text-(--text-label) font-medium text-fg">
                {props.unreadWhileAway() > 0
                  ? `${props.unreadWhileAway()} new ${props.unreadWhileAway() === 1 ? "message" : "messages"}`
                  : "Jump to latest"}
              </Text>
            </View>
          </View>
        ) : null
      }
    </View>
  );
}
