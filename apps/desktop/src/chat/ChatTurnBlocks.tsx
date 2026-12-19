import { type Accessor, Text, View } from "nsh";

import { AgentMark, Icon } from "../ui/index.ts";
import type { BackgroundWorkVm, ChangedFileVm, LiveActivityVm, PlanTaskVm } from "./types.ts";

export interface ChatLiveActivityRowProps {
  readonly activity: Accessor<LiveActivityVm | null>;
  readonly expanded: Accessor<boolean>;
  readonly onToggle: () => void;
}

/**
 * Live activity row at the end of a streaming turn (`ChatThread.dc.html`, decisions 0117, 0119,
 * 0150): 16px Sigo halftone mark + shimmer step label + elapsed time & running subagent count,
 * expandable to reveal the current run's calls.
 */
export function ChatLiveActivityRow(props: ChatLiveActivityRowProps) {
  return (
    <View>
      {() => {
        const live = props.activity();
        if (!live) return null;
        const isExpanded = props.expanded();
        const facts =
          live.agentCount > 0
            ? `${live.elapsedLabel} · ${live.agentCount} ${live.agentCount === 1 ? "agent" : "agents"}`
            : live.elapsedLabel;
        const hasCalls = live.calls.length > 0;

        return (
          <View testID="chat-live-activity" class="w-full max-w-[720px] self-center px-5 py-1">
            <View
              testID="chat-live-activity-toggle"
              role="button"
              accessibilityLabel={`Running: ${live.step} ${facts}`.trim()}
              class="flex-row items-center gap-2 rounded-(--radius-row) px-2 py-1 hover:bg-fill-hover cursor-default"
              onPress={() => {
                if (hasCalls) props.onToggle();
              }}
            >
              <AgentMark agent="sigo" size="md" />
              <Text class="text-(--text-label) font-medium text-fg-muted">{live.step}</Text>
              {facts.length > 0 ? (
                <Text class="text-(--text-label) text-fg-subtle">{facts}</Text>
              ) : null}
              {hasCalls ? (
                <Icon
                  name={isExpanded ? "chevron-down" : "chevron-right"}
                  size="xs"
                  tone="subtle"
                />
              ) : null}
            </View>

            {isExpanded && hasCalls ? (
              <View testID="chat-live-activity-calls" class="pl-6 pt-1 gap-1.5">
                {live.calls.map((call) => (
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-(--text-body-lg) text-fg-subtle">
                      {call.background ? "Started in background" : call.verb}
                    </Text>
                    <Text class="text-(--text-body-lg) text-fg-subtle flex-1 truncate">
                      {call.what}
                    </Text>
                    <Icon name="chevron-right" size="xs" tone="subtle" />
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        );
      }}
    </View>
  );
}

export interface ChatTurnChangesCardProps {
  readonly files: Accessor<readonly ChangedFileVm[]>;
  readonly onOpenFile?: (path: string, diffPatch?: string | null) => void;
  readonly onUndo?: () => void;
  readonly onViewChanges?: () => void;
}

/**
 * End-of-turn edited files summary card (`ChatThread.dc.html`, decision 0150):
 * `Edited N files +X -Y` header with per-file 30px rows invoking `onOpenFile` (wired in SIGO-1112).
 */
export function ChatTurnChangesCard(props: ChatTurnChangesCardProps) {
  return (
    <View>
      {() => {
        const files = props.files();
        if (files.length === 0) return null;
        const totalAdded = files.reduce((sum, f) => sum + f.added, 0);
        const totalRemoved = files.reduce((sum, f) => sum + f.removed, 0);
        const title = `Edited ${files.length} ${files.length === 1 ? "file" : "files"}`;

        return (
          <View
            testID="chat-turn-changes-card"
            accessibilityLabel="Files changed in this turn"
            class="rounded-(--radius-card) corner-squircle border border-line-hair bg-surface-card overflow-hidden"
          >
            <View class="flex-row items-center gap-2 px-3 py-2 border-b border-line-hair">
              <Text class="text-(--text-body) font-medium text-fg">{title}</Text>
              <View class="flex-row items-center gap-1.5">
                <Text class="text-(--text-label) text-fg-diff-added">{`+${totalAdded}`}</Text>
                <Text class="text-(--text-label) text-fg-diff-removed">{`-${totalRemoved}`}</Text>
              </View>
              <View class="flex-1" />
              {props.onUndo ? (
                <View
                  testID="chat-changes-undo"
                  role="button"
                  accessibilityLabel="Undo turn changes"
                  class="px-2 py-0.5 rounded-(--radius-inner) hover:bg-fill-hover cursor-default"
                  onPress={props.onUndo}
                >
                  <Text class="text-(--text-label) text-fg-muted">Undo</Text>
                </View>
              ) : null}
              {props.onViewChanges ? (
                <View
                  testID="chat-changes-view-all"
                  role="button"
                  accessibilityLabel="View changes"
                  class="px-2 py-0.5 rounded-(--radius-inner) hover:bg-fill-hover cursor-default"
                  onPress={props.onViewChanges}
                >
                  <Text class="text-(--text-label) font-medium text-fg">View changes</Text>
                </View>
              ) : null}
            </View>
            <View class="py-1">
              {files.map((file) => (
                <View
                  testID={`chat-changed-file-${file.name}`}
                  role="button"
                  accessibilityLabel={`Open diff for ${file.path}`}
                  class="h-[30px] flex-row items-center gap-2 px-3 hover:bg-fill-hover cursor-default"
                  onPress={() => props.onOpenFile?.(file.path, file.diffPatch ?? null)}
                >
                  <Text class="text-(--text-body) text-fg">{file.name}</Text>
                  <Text class="text-(--text-label) text-fg-subtle flex-1 truncate">{file.dir}</Text>
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-(--text-label) text-fg-diff-added">{`+${file.added}`}</Text>
                    <Text class="text-(--text-label) text-fg-diff-removed">
                      {`-${file.removed}`}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          </View>
        );
      }}
    </View>
  );
}

export interface ChatTaskBoardProps {
  readonly tasks: Accessor<readonly PlanTaskVm[]>;
  readonly folded: Accessor<boolean>;
  readonly onToggleFold: () => void;
}

/**
 * Pinned Task board above the Composer (`ChatThread.dc.html`, decision 0117).
 * Auto-folds to a single line when a pending request/approval is active or when user collapses it.
 */
export function ChatTaskBoard(props: ChatTaskBoardProps) {
  return (
    <View>
      {() => {
        const tasks = props.tasks();
        if (tasks.length === 0) return null;
        const doneCount = tasks.filter((t) => t.status === "completed").length;
        const activeTask = tasks.find((t) => t.status === "in_progress");
        const countLabel = `${doneCount}/${tasks.length}`;
        const isFolded = props.folded();

        if (isFolded) {
          return (
            <View
              testID="chat-plan-board-folded"
              accessibilityLabel="Tasks"
              class="mx-3 mb-1 rounded-(--radius-row) corner-squircle border border-line-hair bg-surface-card"
            >
              <View
                testID="chat-plan-board-toggle"
                role="button"
                accessibilityLabel={`Expand tasks ${countLabel}`}
                class="flex-row items-center gap-2 px-3 py-1.5 hover:bg-fill-hover cursor-default"
                onPress={props.onToggleFold}
              >
                <Icon name="clock" size="xs" tone="subtle" />
                <Text class="text-(--text-body) font-medium text-fg">{`Tasks ${countLabel}`}</Text>
                {activeTask ? (
                  <Text class="text-(--text-body) text-fg-subtle flex-1 truncate">
                    {`· ${activeTask.activeLabel ?? activeTask.text}`}
                  </Text>
                ) : (
                  <View class="flex-1" />
                )}
                <Icon name="chevron-right" size="xs" tone="subtle" />
              </View>
            </View>
          );
        }

        return (
          <View
            testID="chat-plan-board"
            accessibilityLabel="Tasks"
            class="mx-3 mb-1 rounded-(--radius-card) corner-squircle border border-line-hair bg-surface-card px-3 py-2 gap-1"
          >
            <View
              testID="chat-plan-board-toggle"
              role="button"
              accessibilityLabel={`Collapse tasks ${countLabel}`}
              class="flex-row items-center gap-2 cursor-default"
              onPress={props.onToggleFold}
            >
              <Text class="text-(--text-body) font-medium text-fg flex-1">Tasks</Text>
              <Text class="text-(--text-label) text-fg-subtle">{countLabel}</Text>
              <Icon name="chevron-down" size="xs" tone="subtle" />
            </View>
            <View class="gap-0.5 pt-0.5">
              {tasks.map((task) => {
                const isDone = task.status === "completed";
                const isActive = task.status === "in_progress";
                return (
                  <View
                    class={
                      isActive
                        ? "min-h-[28px] flex-row items-center gap-2.5 px-1.5 rounded-(--radius-row) bg-fill-faint"
                        : "min-h-[28px] flex-row items-center gap-2.5 px-1.5"
                    }
                  >
                    <Icon
                      name={isDone ? "check" : isActive ? "loader-2" : "clock"}
                      size="xs"
                      tone={isActive ? "accent" : "subtle"}
                    />
                    <Text
                      class={
                        isDone
                          ? "text-(--text-body) text-fg-subtle flex-1"
                          : isActive
                            ? "text-(--text-body) font-medium text-fg flex-1"
                            : "text-(--text-body) text-fg-muted flex-1"
                      }
                    >
                      {task.text}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
        );
      }}
    </View>
  );
}

export interface ChatBackgroundStripProps {
  readonly items: Accessor<readonly BackgroundWorkVm[]>;
  readonly expanded: Accessor<boolean>;
  readonly onToggleExpand: () => void;
  readonly onDismiss?: (id: string) => void;
}

/**
 * Pinned Background strip above the Composer (`ChatThread.dc.html`, decisions 0117, 0121, 0148):
 * defaults to folded when 3 or more items are running; shows up to 3 rows when expanded.
 */
export function ChatBackgroundStrip(props: ChatBackgroundStripProps) {
  return (
    <View>
      {() => {
        const items = props.items();
        if (items.length === 0) return null;
        const isExpanded = props.expanded();
        const runningCount = items.filter((b) => b.status === "running").length;
        const summary =
          runningCount > 0
            ? `${runningCount} ${runningCount === 1 ? "background task" : "background tasks"} running`
            : `${items.length} background ${items.length === 1 ? "task" : "tasks"}`;

        if (!isExpanded) {
          return (
            <View
              testID="chat-bg-strip-folded"
              accessibilityLabel="Background work"
              class="mx-3 mb-1 rounded-(--radius-row) corner-squircle border border-line-hair bg-surface-card"
            >
              <View
                testID="chat-bg-strip-toggle"
                role="button"
                accessibilityLabel={`Expand ${summary}`}
                class="flex-row items-center gap-2 px-3 py-1.5 hover:bg-fill-hover cursor-default"
                onPress={props.onToggleExpand}
              >
                <Text class="text-(--text-body) font-medium text-fg flex-1">{summary}</Text>
                {runningCount > 0 ? <Icon name="loader-2" size="xs" tone="subtle" /> : null}
                <Icon name="chevron-right" size="xs" tone="subtle" />
              </View>
            </View>
          );
        }

        const visible = items.slice(0, 3);
        return (
          <View
            testID="chat-bg-strip"
            accessibilityLabel="Background work"
            class="mx-3 mb-1 rounded-(--radius-card) corner-squircle border border-line-hair bg-surface-card px-3 py-1.5 gap-1"
          >
            {items.length >= 3 ? (
              <View
                testID="chat-bg-strip-toggle"
                role="button"
                accessibilityLabel="Collapse background work"
                class="flex-row items-center justify-between py-0.5 cursor-default"
                onPress={props.onToggleExpand}
              >
                <Text class="text-(--text-label) font-medium text-fg-muted">{summary}</Text>
                <Icon name="chevron-down" size="xs" tone="subtle" />
              </View>
            ) : null}
            {visible.map((item) => (
              <View class="flex-row items-center gap-2 py-1 border-t border-line-hair">
                <View class="flex-1 gap-0.5">
                  <View class="flex-row items-center gap-2">
                    <Text class="text-(--text-body) font-medium text-fg">{item.name}</Text>
                    <Text class="text-(--text-body) text-fg-subtle flex-1 truncate">
                      {item.desc}
                    </Text>
                    <Text
                      class={
                        item.status === "failed"
                          ? "text-(--text-label) text-danger"
                          : "text-(--text-label) text-fg-subtle"
                      }
                    >
                      {item.meta}
                    </Text>
                    {item.status === "running" ? (
                      <Icon name="loader-2" size="xs" tone="subtle" />
                    ) : item.status === "done" ? (
                      <Icon name="check" size="xs" tone="done" />
                    ) : null}
                  </View>
                  <Text class="font-mono text-(--text-label) text-fg-subtle truncate">
                    {item.latest}
                  </Text>
                </View>
                {item.status !== "running" && props.onDismiss ? (
                  <View
                    testID={`chat-bg-dismiss-${item.id}`}
                    role="button"
                    accessibilityLabel={`Dismiss ${item.name}`}
                    class="p-1 rounded-(--radius-inner) hover:bg-fill-hover cursor-default"
                    onPress={() => props.onDismiss?.(item.id)}
                  >
                    <Icon name="x" size="xs" tone="subtle" />
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        );
      }}
    </View>
  );
}
