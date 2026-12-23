import { type Accessor, Text, View } from "nsh";
import { TextView } from "nsh/base";

import { Icon } from "../ui/index.ts";
import { ChatToolGroup, ChatToolRow } from "./ChatToolRow.tsx";
import { ChatTurnChangesCard } from "./ChatTurnBlocks.tsx";
import type { ChatDetailMode, ChatRowVm } from "./types.ts";

export interface ChatRowViewProps {
  readonly row: Accessor<ChatRowVm>;
  readonly expandedIds: Accessor<ReadonlySet<string>>;
  readonly detailMode: Accessor<ChatDetailMode>;
  readonly copiedRowId: Accessor<string | null>;
  readonly onToggleExpand: (rowId: string) => void;
  readonly onCopyText: (text: string, label: string, rowId?: string) => void;
  readonly onOpenFile?: (path: string, diffPatch?: string | null) => void;
}

/**
 * Virtualized `<List>` row renderer for native Chat (`ChatThread`, `ChatBlocks`, `ChatToolRow`,
 * `ChatToolGroup`). Keeps ZERO per-row signals so NSH cell recycling stays O(viewport) with
 * minimal QuickJS GC pressure.
 */
export function ChatRowView(props: ChatRowViewProps) {
  return (
    <View
      testID={`chat-row-${props.row().id}`}
      class="w-full max-w-[720px] self-center px-5 py-1.5"
    >
      {() => {
        const current = props.row();
        const isCopied = props.copiedRowId() === current.id;

        if (current.kind === "divider") {
          return (
            <View
              testID={`chat-divider-${current.id}`}
              accessibilityLabel={current.title || "New conversation"}
              class="flex-row items-center gap-2.5 py-2"
            >
              <View class="flex-1 h-[1px] bg-line-hair" />
              <Text class="text-(--text-caption) text-fg-subtle">
                {current.title || "New conversation"}
              </Text>
              <View class="flex-1 h-[1px] bg-line-hair" />
            </View>
          );
        }

        if (
          current.kind === "notice" ||
          current.kind === "command" ||
          current.kind === "command_output"
        ) {
          return (
            <View testID={`chat-notice-${current.id}`} role="status" class="gap-1 py-1">
              <View class="flex-row items-center gap-1.5">
                <Text class="text-(--text-label) font-medium text-fg-muted">
                  {current.title || current.noticeKind || "Note"}
                </Text>
                {current.what.length > 0 ? (
                  <Text class="text-(--text-label) text-fg-subtle">{`· ${current.what}`}</Text>
                ) : null}
              </View>
              {current.text.length > 0 ? (
                <View class="rounded-(--radius-row) bg-fill-faint px-3 py-1.5">
                  <Text class="font-mono text-(--text-label) text-fg-muted">{current.text}</Text>
                </View>
              ) : null}
            </View>
          );
        }

        if (current.kind === "subagent") {
          const isExpanded =
            props.detailMode() === "detailed" || props.expandedIds().has(current.id);
          const isRunning = current.status === "running";
          return (
            <View
              testID={`chat-subagent-${current.id}`}
              class="rounded-(--radius-row) corner-squircle border border-line-hair bg-surface-card px-3 py-2 gap-1.5"
            >
              <View
                role="button"
                accessibilityLabel={`Subagent ${current.subagentName ?? current.title}`}
                class="flex-row items-center gap-2 cursor-default"
                onPress={() => props.onToggleExpand(current.id)}
              >
                <Icon name="sparkles" size="xs" tone="muted" />
                <Text class="text-(--text-body) font-medium text-fg">
                  {current.subagentName ?? current.title}
                </Text>
                <Text class="text-(--text-body) text-fg-subtle flex-1 truncate">
                  {current.subagentTask ?? current.what}
                </Text>
                {current.subagentMeta ? (
                  <Text class="text-(--text-caption) text-fg-subtle">{current.subagentMeta}</Text>
                ) : null}
                {isRunning ? <Icon name="loader-2" size="xs" tone="subtle" /> : null}
                <Icon
                  name={isExpanded ? "chevron-down" : "chevron-right"}
                  size="xs"
                  tone="subtle"
                />
              </View>
              {isExpanded && current.subagentResult ? (
                <View class="border-t border-line-hair pt-1.5 gap-1">
                  <Text class="text-(--text-caption) font-medium text-fg-subtle">Result</Text>
                  <Text class="text-(--text-body) text-fg-muted">{current.subagentResult}</Text>
                </View>
              ) : null}
            </View>
          );
        }

        if (
          current.kind === "turn_changes" &&
          current.changedFiles &&
          current.changedFiles.length > 0
        ) {
          return (
            <ChatTurnChangesCard
              files={() => current.changedFiles ?? []}
              {...(props.onOpenFile !== undefined && { onOpenFile: props.onOpenFile })}
            />
          );
        }

        if (current.kind === "plan") {
          const isExpanded = props.expandedIds().has(current.id);
          const doneCount = current.planTasks.filter((t) => t.status === "completed").length;
          const label =
            current.title.length > 0
              ? current.title
              : `Completed ${doneCount} ${doneCount === 1 ? "task" : "tasks"}`;
          return (
            <View testID={`chat-plan-row-${current.id}`} class="gap-1">
              <View
                role="button"
                accessibilityLabel={label}
                class="flex-row items-center gap-1.5 py-0.5 cursor-default"
                onPress={() => props.onToggleExpand(current.id)}
              >
                <Text class="text-(--text-body-lg) text-fg-subtle">{label}</Text>
                <Icon
                  name={isExpanded ? "chevron-down" : "chevron-right"}
                  size="xs"
                  tone="subtle"
                />
              </View>
              {isExpanded && current.planTasks.length > 0 ? (
                <View class="pl-3 gap-1">
                  {current.planTasks.map((task) => (
                    <View class="flex-row items-center gap-2">
                      <Icon
                        name={task.status === "completed" ? "check" : "clock"}
                        size="xs"
                        tone="subtle"
                      />
                      <Text class="text-(--text-body) text-fg-muted">{task.text}</Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          );
        }

        if (current.kind === "tool_group") {
          return (
            <ChatToolGroup
              row={() => current}
              expandedIds={props.expandedIds}
              detailMode={props.detailMode}
              onToggleExpand={props.onToggleExpand}
              {...(props.onOpenFile !== undefined && { onOpenFile: props.onOpenFile })}
            />
          );
        }

        if (current.kind === "tool" || current.kind === "thinking") {
          return (
            <ChatToolRow
              row={() => current}
              expandedIds={props.expandedIds}
              detailMode={props.detailMode}
              onToggleExpand={props.onToggleExpand}
              onCopyText={props.onCopyText}
              {...(props.onOpenFile !== undefined && { onOpenFile: props.onOpenFile })}
            />
          );
        }

        // User message: right-aligned 24px bubble (`ChatThread.dc.html`, decision 0096 & 0117).
        const isUser = current.role === "user";
        if (isUser) {
          return (
            <View testID={`chat-message-${current.id}`} class="items-end gap-1">
              <View
                class={
                  current.queued
                    ? "max-w-[78%] rounded-(--radius-bubble) bg-fill-regular px-4 py-2.5 gap-1 opacity-55"
                    : "max-w-[78%] rounded-(--radius-bubble) bg-fill-regular px-4 py-2.5 gap-1"
                }
              >
                {current.queued ? (
                  <Text
                    testID={`chat-queued-label-${current.id}`}
                    class="text-(--text-caption) text-fg-subtle"
                  >
                    Queued
                  </Text>
                ) : null}
                {current.imageLabels && current.imageLabels.length > 0 ? (
                  <View
                    testID={`chat-message-images-${current.id}`}
                    role="group"
                    accessibilityLabel={current.imageLabels.join(", ")}
                    class="flex-row flex-wrap gap-1.5"
                  >
                    {current.imageLabels.map((imgLabel) => (
                      <View class="flex-row items-center gap-1 rounded-(--radius-inner) bg-fill-strong px-2 py-0.5">
                        <Icon name="image" size="xs" tone="muted" />
                        <Text class="text-(--text-caption) text-fg-muted">{imgLabel}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                {current.text.length > 0 ? (
                  <Text class="text-(--text-body-xl) text-fg">{current.text}</Text>
                ) : null}
              </View>
              <View class="flex-row items-center gap-2 px-1">
                {current.timestamp ? (
                  <Text class="text-(--text-caption) text-fg-subtle">{current.timestamp}</Text>
                ) : null}
                {current.text.length > 0 ? (
                  <View
                    testID={`chat-copy-row-${current.id}`}
                    role="button"
                    accessibilityLabel={isCopied ? "Copied message" : "Copy message"}
                    class="p-1 rounded-(--radius-inner) hover:bg-fill-hover cursor-default"
                    onPress={() => props.onCopyText(current.text, "message", current.id)}
                  >
                    <Icon
                      name={isCopied ? "check" : "copy"}
                      size="xs"
                      tone={isCopied ? "done" : "subtle"}
                    />
                  </View>
                ) : null}
              </View>
            </View>
          );
        }

        // Assistant message: clean 15/24 prose in reading column (no frame box).
        return (
          <View testID={`chat-message-${current.id}`} class="gap-1.5">
            {current.text.length > 0 ? (
              <TextView
                markdown={current.text}
                options={{ streaming: current.streaming }}
                selectable
                codeBlockScrollbar={false}
                codeBlockActions={[{ id: "copy", label: "Copy code" }]}
                class="text-(--text-body-xl) text-fg"
              />
            ) : null}

            {/* Subtle footer actions: Copy button (check for 1.5s) + timestamp / worked duration */}
            {!current.streaming && current.text.length > 0 ? (
              <View class="flex-row items-center gap-2 pt-0.5">
                <View
                  testID={`chat-copy-row-${current.id}`}
                  role="button"
                  accessibilityLabel={isCopied ? "Copied message" : "Copy message"}
                  class="flex-row items-center gap-1 px-1.5 py-0.5 rounded-(--radius-inner) hover:bg-fill-hover cursor-default"
                  onPress={() => props.onCopyText(current.text, "message", current.id)}
                >
                  <Icon
                    name={isCopied ? "check" : "copy"}
                    size="xs"
                    tone={isCopied ? "done" : "subtle"}
                  />
                  {isCopied ? (
                    <Text class="text-(--text-caption) text-status-done">Copied</Text>
                  ) : null}
                </View>
                {current.timestamp || current.workedDuration ? (
                  <Text class="text-(--text-caption) text-fg-subtle">
                    {[
                      current.timestamp,
                      current.workedDuration ? `Worked ${current.workedDuration}` : null,
                    ]
                      .filter((part): part is string => Boolean(part))
                      .join(" · ")}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        );
      }}
    </View>
  );
}
