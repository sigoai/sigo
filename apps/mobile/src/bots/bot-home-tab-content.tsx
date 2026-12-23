// Bot home tab content: task groups and the Materials tab with delivery evidence and Bot files.
import {
  formatDeliveryMaterialsSummary,
  formatTaskWaitingTag,
  groupBotTasksForHome,
  type BotDeliveryProof,
  type BotDocument,
  type BotDocumentKind,
  type BotTask,
} from "@sigo/bots/contract";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon, StatusDot } from "../ui/index.ts";
import { botHomeStyles as styles } from "./bot-home-styles.ts";

function TaskGroup({
  label,
  status,
  tasks,
  openableTaskIds,
  onSelectTask,
}: {
  readonly label: string;
  readonly status: "attention" | "active" | "done" | "idle";
  readonly tasks: readonly BotTask[];
  readonly openableTaskIds: ReadonlySet<string>;
  readonly onSelectTask: (task: BotTask) => void;
}) {
  const colors = useThemeColors();
  return (
    <View className="gap-1.5">
      <Text className="px-1 text-label font-semibold text-fg-subtle">
        {`${label} ${tasks.length}`}
      </Text>
      <View className="overflow-hidden rounded-card bg-surface-card">
        {tasks.map((task, index) => {
          const waitingTag =
            task.status === "waiting" ? formatTaskWaitingTag(task.waitingReason) : null;
          return (
            <Pressable
              key={task.id}
              testID={`bot-home-task-${task.number}`}
              accessibilityRole={openableTaskIds.has(task.id) ? "button" : undefined}
              disabled={!openableTaskIds.has(task.id)}
              onPress={() => onSelectTask(task)}
              style={[
                styles.taskRow,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.lineHair,
                },
              ]}
            >
              <StatusDot status={status} size="sm" />
              <Text className="font-mono text-label text-fg-subtle">{`#${task.number}`}</Text>
              <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg">
                {task.title}
              </Text>
              {waitingTag !== null && (
                <Text className="shrink-0 text-label text-fg-muted">{waitingTag}</Text>
              )}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function BotHomeTasksTab({
  tasks,
  openableTaskIds,
  onSelectTask,
}: {
  readonly tasks: readonly BotTask[];
  /** Tasks with a decision card in the loaded chat; the other rows have nowhere to go and are not pressable. */
  readonly openableTaskIds: ReadonlySet<string>;
  readonly onSelectTask: (task: BotTask) => void;
}) {
  const colors = useThemeColors();
  const [doneExpanded, setDoneExpanded] = useState(false);
  const groups = groupBotTasksForHome(tasks);
  return (
    <View testID="bot-home-tasks-tab" className="gap-3.5">
      {groups.needsYou.length > 0 && (
        <TaskGroup
          label="Needs you"
          status="attention"
          tasks={groups.needsYou}
          openableTaskIds={openableTaskIds}
          onSelectTask={onSelectTask}
        />
      )}
      {groups.inProgress.length > 0 && (
        <TaskGroup
          label="In progress"
          status="active"
          tasks={groups.inProgress}
          openableTaskIds={openableTaskIds}
          onSelectTask={onSelectTask}
        />
      )}
      {groups.planned.length > 0 && (
        <TaskGroup
          label="Planned"
          status="idle"
          tasks={groups.planned}
          openableTaskIds={openableTaskIds}
          onSelectTask={onSelectTask}
        />
      )}
      {groups.done.length > 0 && (
        <View className="gap-1.5">
          <Pressable
            testID="bot-home-done-toggle"
            accessibilityRole="button"
            accessibilityState={{ expanded: doneExpanded }}
            onPress={() => setDoneExpanded((current) => !current)}
            className="min-h-[44px] flex-row items-center gap-2.5 rounded-card bg-surface-card px-3.5"
          >
            <StatusDot status="done" size="sm" />
            <Text className="flex-1 text-body text-fg-muted">{`Done ${groups.done.length}`}</Text>
            <Icon
              accessible={false}
              name={doneExpanded ? "chevron-down" : "chevron-forward"}
              size={14}
              color={colors.fgSubtle}
            />
          </Pressable>
          {doneExpanded && (
            <TaskGroup
              label="Completed"
              status="done"
              tasks={groups.done}
              openableTaskIds={openableTaskIds}
              onSelectTask={onSelectTask}
            />
          )}
        </View>
      )}
      {tasks.length === 0 && (
        <Text className="py-4 text-center text-body text-fg-subtle">
          No tasks yet. Send a message to get started.
        </Text>
      )}
    </View>
  );
}

export function BotHomeMaterialsTab({
  documents,
  proofs,
  onOpenProof,
  onSaveDocument,
}: {
  readonly documents: readonly BotDocument[];
  readonly proofs: readonly BotDeliveryProof[];
  readonly onOpenProof: (proof: BotDeliveryProof) => void;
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
      {/* Reverse-chronological delivery evidence */}
      <View className="gap-1.5">
        <Text className="px-1 text-label font-semibold text-fg-subtle">Delivery evidence</Text>
        {proofs.length === 0 ? (
          <View className="rounded-card bg-surface-card p-3.5">
            <Text className="text-body text-fg-subtle">No deliveries yet.</Text>
          </View>
        ) : (
          <View className="overflow-hidden rounded-card bg-surface-card">
            {[...proofs]
              .sort((a, b) => b.createdAt - a.createdAt)
              .map((proof, index) => (
                <Pressable
                  key={proof.id}
                  testID={`bot-home-proof-${proof.id}`}
                  accessibilityRole="button"
                  onPress={() => onOpenProof(proof)}
                  style={[
                    styles.taskRow,
                    index > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: colors.lineHair,
                    },
                  ]}
                >
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text numberOfLines={1} className="text-body font-medium text-fg">
                      {`#${proof.taskNumber} ${proof.title}`}
                    </Text>
                    <Text numberOfLines={1} className="text-caption text-fg-subtle">
                      {formatDeliveryMaterialsSummary(proof)}
                    </Text>
                  </View>
                  <Icon
                    accessible={false}
                    name="chevron-forward"
                    size={14}
                    color={colors.fgSubtle}
                  />
                </Pressable>
              ))}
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
