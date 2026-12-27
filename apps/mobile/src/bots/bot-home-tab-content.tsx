// Bot home tab content: the Tasks of the Bot, and the Materials tab with its results and files.
import {
  formatBotRelativeTime,
  type BotDocument,
  type BotDocumentKind,
  type LocalTaskHome,
  type LocalTaskHomeRow,
  type LocalTaskResultRow,
} from "@sigo/bots/contract";
import { resultChanges, type LivePreviewTarget, type ReviewChangesRef } from "@sigo/bots/headless";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon, StatusDot } from "../ui/index.ts";
import { botHomeStyles as styles } from "./bot-home-styles.ts";
import type { BotLocalTasks } from "./use-bot-local-tasks.ts";

/** Why the Tasks are not known here, and what can be done about it. */
export interface UnreadTasks {
  readonly text: string;
  readonly onRetry?: (() => void) | undefined;
}

/** Why the Tasks are not known here. They stay on the computer of the Bot (ADR-0104). */
export function unreadTasks(
  { failed, retry, tasks }: Pick<BotLocalTasks, "failed" | "retry" | "tasks">,
  offline: boolean,
  computer: string,
): UnreadTasks | undefined {
  if (tasks) return undefined;
  if (failed) return { text: "Could not read the Tasks.", onRetry: retry };
  return offline
    ? { text: `They are on ${computer}. Connect it to see them.` }
    : { text: "Reading the Tasks\u2026" };
}

/** What a press on a Task does, when there is something to see. */
type OpenTask = (taskId: string) => (() => void) | undefined;

function TaskGroup({
  label,
  status,
  tasks,
  openTask,
  openDetails,
}: {
  readonly label: string;
  readonly status: "attention" | "active" | "done" | "idle";
  readonly tasks: readonly LocalTaskHomeRow[];
  readonly openTask: OpenTask;
  /** Set when a press shows something else than the words of the Task. */
  readonly openDetails?: ((taskId: string) => void) | undefined;
}) {
  const colors = useThemeColors();
  if (tasks.length === 0) return null;
  return (
    <View className="gap-1.5">
      <Text className="px-1 text-label font-semibold text-fg-subtle">
        {`${label} ${tasks.length}`}
      </Text>
      <View className="overflow-hidden rounded-card bg-surface-card">
        {tasks.map((task, index) => {
          const open = openTask(task.id);
          return (
            <View
              key={task.id}
              style={[
                styles.taskRow,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.lineHair,
                },
              ]}
            >
              <Pressable
                testID={`bot-home-task-${task.id}`}
                accessibilityRole={open ? "button" : undefined}
                disabled={!open}
                onPress={open}
                className="min-h-11 min-w-0 flex-1 flex-row items-center gap-2.5"
              >
                <StatusDot status={status} size="sm" />
                <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg">
                  {task.title}
                </Text>
                {task.note !== undefined && (
                  <Text className="shrink-0 text-label text-fg-muted">{task.note}</Text>
                )}
              </Pressable>
              {openDetails && (
                <Pressable
                  testID={`bot-home-details-${task.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Details of ${task.title}`}
                  onPress={() => openDetails(task.id)}
                  className="-mr-2.5 h-11 w-11 items-center justify-center"
                >
                  <Icon
                    accessible={false}
                    name="ellipsis-horizontal"
                    size={18}
                    color={colors.fgMuted}
                  />
                </Pressable>
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}

export function BotHomeTasksTab({
  home,
  unread,
  openTask,
  openDetails,
}: {
  readonly home: LocalTaskHome;
  readonly unread?: UnreadTasks | undefined;
  readonly openTask: OpenTask;
  /** Shows the words of an open Task, which can be changed there. */
  readonly openDetails: (taskId: string) => void;
}) {
  const colors = useThemeColors();
  const [doneExpanded, setDoneExpanded] = useState(false);
  const { needsYou, working, nobodyWorking, done } = home;
  const details = (taskId: string) => () => openDetails(taskId);
  if (needsYou.length + working.length + nobodyWorking.length + done.length === 0) {
    return (
      <View testID="bot-home-tasks-tab" className="items-center gap-3 py-4">
        <Text className="text-center text-body text-fg-subtle">
          {unread?.text ?? "No tasks yet. Send a message to get started."}
        </Text>
        {unread?.onRetry && (
          <Button size="small" variant="secondary" onPress={unread.onRetry}>
            Try again
          </Button>
        )}
      </View>
    );
  }
  return (
    <View testID="bot-home-tasks-tab" className="gap-3.5">
      <TaskGroup
        label="Needs you"
        status="attention"
        tasks={needsYou}
        openTask={openTask}
        openDetails={openDetails}
      />
      <TaskGroup label="Working" status="active" tasks={working} openTask={details} />
      <TaskGroup label="Nobody working" status="idle" tasks={nobodyWorking} openTask={details} />
      {done.length > 0 && (
        <View className="gap-1.5">
          <Pressable
            testID="bot-home-done-toggle"
            accessibilityRole="button"
            accessibilityState={{ expanded: doneExpanded }}
            onPress={() => setDoneExpanded((current) => !current)}
            className="min-h-[44px] flex-row items-center gap-2.5 rounded-card bg-surface-card px-3.5"
          >
            <StatusDot status="done" size="sm" />
            <Text className="flex-1 text-body text-fg-muted">{`Done ${done.length}`}</Text>
            <Icon
              accessible={false}
              name={doneExpanded ? "chevron-down" : "chevron-forward"}
              size={14}
              color={colors.fgSubtle}
            />
          </Pressable>
          {doneExpanded && (
            <TaskGroup label="Completed" status="done" tasks={done} openTask={openTask} />
          )}
        </View>
      )}
    </View>
  );
}

/** One result: its changes, and the preview that came with it. */
function ResultRow({
  result: { captured, preview, presentedAt, revision, taskId, title },
  first,
  now,
  onOpenChanges,
  onOpenPreview,
}: {
  readonly result: LocalTaskResultRow;
  readonly first: boolean;
  readonly now: number;
  /** Undefined when Sigo captured no files. */
  readonly onOpenChanges: (() => void) | undefined;
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const colors = useThemeColors();
  return (
    <View
      style={[
        styles.taskRow,
        !first && {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: colors.lineHair,
        },
      ]}
    >
      <Pressable
        testID={`bot-home-result-${taskId}`}
        accessibilityRole={onOpenChanges ? "button" : undefined}
        disabled={!onOpenChanges}
        onPress={onOpenChanges}
        className="min-w-0 flex-1 flex-row items-center gap-2.5"
      >
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="text-body font-medium text-fg">
            {title}
          </Text>
          <Text numberOfLines={1} className="text-caption text-fg-subtle">
            {`r${revision} \u00b7 ${formatBotRelativeTime(presentedAt, now)}`}
          </Text>
        </View>
        {captured && (
          <Text className="text-caption">
            <Text className="text-fg-diff-added">{`+${captured.addedLines}`}</Text>{" "}
            <Text className="text-fg-diff-removed">{`\u2212${captured.removedLines}`}</Text>
          </Text>
        )}
      </Pressable>
      {preview && onOpenPreview && (
        <Button
          size="small"
          variant="secondary"
          testID={`bot-home-preview-${taskId}`}
          accessibilityLabel={
            preview.asleep ? `Wake and open ${preview.title}` : `Open ${preview.title}`
          }
          onPress={onOpenPreview}
        >
          Preview
        </Button>
      )}
    </View>
  );
}

export function BotHomeMaterialsTab({
  documents,
  results,
  now,
  onOpenChanges,
  onOpenPreview,
  onSaveDocument,
}: {
  readonly documents: readonly BotDocument[];
  readonly results: readonly LocalTaskResultRow[];
  readonly now: number;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  /** Undefined while the computer cannot be reached. */
  readonly onOpenPreview?: ((target: LivePreviewTarget) => void) | undefined;
  readonly onSaveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
}) {
  const colors = useThemeColors();
  const [editingDoc, setEditingDoc] = useState<BotDocumentKind | null>(null);
  const [docDraft, setDocDraft] = useState("");
  const [savingDoc, setSavingDoc] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  function openDocumentEditor(doc: BotDocument) {
    setEditingDoc(doc.kind);
    setDocDraft(doc.content);
    setSaveFailed(false);
  }

  async function saveActiveDocument() {
    if (!editingDoc || savingDoc) return;
    setSavingDoc(true);
    setSaveFailed(false);
    try {
      await onSaveDocument(editingDoc, docDraft);
      setEditingDoc(null);
    } catch {
      setSaveFailed(true);
    } finally {
      setSavingDoc(false);
    }
  }

  return (
    <View testID="bot-home-materials-tab" className="gap-3.5">
      <View className="gap-1.5">
        <Text className="px-1 text-label font-semibold text-fg-subtle">Results</Text>
        {results.length === 0 ? (
          <View className="rounded-card bg-surface-card p-3.5">
            <Text className="text-body text-fg-subtle">No results yet.</Text>
          </View>
        ) : (
          <View className="overflow-hidden rounded-card bg-surface-card">
            {results.map((result, index) => {
              const { attemptId, preview } = result;
              const changes = resultChanges(result);
              return (
                <ResultRow
                  key={attemptId}
                  result={result}
                  first={index === 0}
                  now={now}
                  onOpenChanges={changes && (() => onOpenChanges(changes))}
                  onOpenPreview={
                    preview && onOpenPreview && (() => onOpenPreview({ attemptId, preview }))
                  }
                />
              );
            })}
          </View>
        )}
      </View>

      {/* SOUL.md & MEMORY.md */}
      <View className="gap-1.5">
        <Text className="px-1 text-label font-semibold text-fg-subtle">Bot files</Text>
        {editingDoc !== null ? (
          <View className="gap-2 rounded-card bg-surface-card p-3.5">
            <Text className="font-mono text-label font-semibold text-fg">
              {editingDoc === "soul" ? "SOUL.md" : "MEMORY.md"}
            </Text>
            <TextInput
              testID={`bot-doc-editor-${editingDoc}`}
              value={docDraft}
              onChangeText={setDocDraft}
              multiline
              className="min-h-[140px] rounded-xl bg-surface-card-dim p-3 font-mono text-label text-fg"
            />
            {saveFailed && (
              <Callout tone="destructive" alert testID="bot-doc-error">
                {`Could not save ${editingDoc === "soul" ? "SOUL.md" : "MEMORY.md"}. Check the connection to this Bot and try again.`}
              </Callout>
            )}
            <View className="flex-row justify-end gap-2">
              <Button size="small" variant="ghost" onPress={() => setEditingDoc(null)}>
                Cancel
              </Button>
              <Button
                size="small"
                variant="primary"
                disabled={savingDoc}
                testID="bot-doc-save"
                onPress={() => void saveActiveDocument()}
              >
                {savingDoc ? "Saving…" : "Save"}
              </Button>
            </View>
          </View>
        ) : (
          <View className="overflow-hidden rounded-card bg-surface-card">
            {documents.map((doc, index) => (
              <Pressable
                key={doc.kind}
                testID={`bot-doc-row-${doc.kind}`}
                accessibilityRole="button"
                onPress={() => openDocumentEditor(doc)}
                style={[
                  styles.taskRow,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: colors.lineHair,
                  },
                ]}
              >
                <Icon
                  accessible={false}
                  name="document-text-outline"
                  size={16}
                  color={colors.fgMuted}
                />
                <View className="min-w-0 flex-1">
                  <Text className="font-mono text-body font-medium text-fg">
                    {doc.kind === "soul" ? "SOUL.md" : "MEMORY.md"}
                  </Text>
                  <Text numberOfLines={1} className="text-caption text-fg-subtle">
                    {doc.content.split("\n")[0] || "Empty"}
                  </Text>
                </View>
                <Icon accessible={false} name="chevron-forward" size={14} color={colors.fgSubtle} />
              </Pressable>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}
