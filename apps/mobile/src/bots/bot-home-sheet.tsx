// Bot Home panel content (Decisions 0051 & 0053, board IOSBotChat sheet=half|full).
// Hosted inside a two-detent Sheet on phone (`size="two-detent"`) and a collapsible right column on iPad (`IPadSplit`).
import {
  BOT_AUTONOMY_LEVELS,
  formatDeliveryMaterialsSummary,
  formatTaskWaitingTag,
  groupBotTasksForHome,
  type BotAutonomyLevel,
  type BotDeliveryProof,
  type BotDocument,
  type BotDocumentKind,
  type BotSummary,
  type BotTask,
} from "@sigo/bots/contract";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  BotAvatar,
  Button,
  Icon,
  Segmented,
  Sheet,
  SheetScrollView,
  StatusDot,
  Toggle,
  type SheetController,
} from "../ui/index.ts";

type HomeTab = "tasks" | "materials";

const HOME_TABS = [
  { value: "tasks", label: "Tasks" },
  { value: "materials", label: "Materials" },
] as const;

const AUTONOMY_LABELS: Record<BotAutonomyLevel, string> = {
  ask_everything: "Ask everything",
  routine_questions: "Routine questions",
  all_except_guardrails: "All except guardrails",
};

export interface BotHomePanelProps {
  readonly bot: BotSummary;
  readonly tasks: readonly BotTask[];
  readonly documents: readonly BotDocument[];
  readonly proofs: readonly BotDeliveryProof[];
  readonly onSelectTask: (task: BotTask) => void;
  readonly onOpenProof: (proof: BotDeliveryProof) => void;
  readonly onSaveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
  readonly onUpdateAutonomy: (level: BotAutonomyLevel) => Promise<void>;
  readonly onToggleGuardrail: (ruleId: string, enabled: boolean) => Promise<void>;
  readonly onTogglePause: () => Promise<void>;
  readonly onDeleteBot: () => Promise<void>;
  readonly inSheet?: boolean | undefined;
  readonly settingsOpen?: boolean | undefined;
  readonly onSettingsOpenChange?: ((open: boolean) => void) | undefined;
  /** Open straight into Bot settings (for example from `Open model settings` on an `Error` card). */
  readonly initialSettingsOpen?: boolean | undefined;
  /** The `Bot model` section shown first in Bot settings (decision 0122). */
  readonly modelSettings?: ReactNode;
}

export function BotHomeContent({
  bot,
  tasks,
  documents,
  proofs,
  onSelectTask,
  onOpenProof,
  onSaveDocument,
  onUpdateAutonomy,
  onToggleGuardrail,
  onTogglePause,
  onDeleteBot,
  inSheet = false,
  settingsOpen: settingsOpenProp,
  onSettingsOpenChange,
  initialSettingsOpen = false,
  modelSettings,
}: BotHomePanelProps) {
  const colors = useThemeColors();
  const [activeTab, setActiveTab] = useState<HomeTab>("tasks");
  const [internalSettingsOpen, setInternalSettingsOpen] = useState(initialSettingsOpen);
  const settingsOpen = settingsOpenProp ?? internalSettingsOpen;
  function setSettingsOpen(next: boolean | ((current: boolean) => boolean)) {
    const resolved = typeof next === "function" ? next(settingsOpen) : next;
    if (onSettingsOpenChange) {
      onSettingsOpenChange(resolved);
    } else {
      setInternalSettingsOpen(resolved);
    }
  }
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [editingDoc, setEditingDoc] = useState<BotDocumentKind | null>(null);
  const [docDraft, setDocDraft] = useState("");
  const [savingDoc, setSavingDoc] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const groups = groupBotTasksForHome(tasks);
  const statusSummary = [
    bot.inProgressCount > 0
      ? `${bot.inProgressCount} ${bot.inProgressCount === 1 ? "task" : "tasks"} running`
      : bot.status === "paused"
        ? "Paused"
        : "Idle",
    bot.runtime === "cloud" ? "cloud" : "local",
  ].join(" · ");

  function openDocumentEditor(doc: BotDocument) {
    setEditingDoc(doc.kind);
    setDocDraft(doc.content);
  }

  async function saveActiveDocument() {
    if (!editingDoc || savingDoc) return;
    setSavingDoc(true);
    try {
      await onSaveDocument(editingDoc, docDraft);
      setEditingDoc(null);
    } finally {
      setSavingDoc(false);
    }
  }

  const Container = inSheet ? SheetScrollView : ScrollView;

  return (
    <Container contentContainerStyle={styles.content} testID="bot-home-content">
      {/* Header: Avatar + Name + Status + Settings Gear */}
      <View className="flex-row items-center gap-3">
        <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="lg" />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="text-title-lg font-bold text-fg">
            {bot.name}
          </Text>
          <Text numberOfLines={1} className="text-body text-fg-muted">
            {statusSummary}
          </Text>
        </View>
        <Pressable
          testID="bot-home-settings-button"
          accessibilityRole="button"
          accessibilityLabel="Bot settings"
          accessibilityState={{ expanded: settingsOpen }}
          onPress={() => setSettingsOpen((current) => !current)}
          style={[styles.gearButton, { backgroundColor: colors.fillKey }]}
        >
          <Icon accessible={false} name="settings-outline" size={18} color={colors.fg} />
        </Pressable>
      </View>

      {settingsOpen ? (
        <View testID="bot-home-settings" className="gap-3">
          {modelSettings}
          <View className="gap-2 rounded-card bg-surface-card p-3.5">
            <Text className="text-label font-semibold text-fg-muted">Autonomy level</Text>
            {BOT_AUTONOMY_LEVELS.map((level) => (
              <Pressable
                key={level}
                testID={`bot-autonomy-${level}`}
                accessibilityRole="radio"
                accessibilityState={{ selected: bot.autonomyLevel === level }}
                onPress={() => void onUpdateAutonomy(level)}
                className="min-h-[40px] flex-row items-center justify-between rounded-xl px-2"
              >
                <Text className="text-body text-fg">{AUTONOMY_LABELS[level]}</Text>
                {bot.autonomyLevel === level && (
                  <Icon accessible={false} name="checkmark" size={16} color={colors.accent} />
                )}
              </Pressable>
            ))}
          </View>

          <View className="gap-2 rounded-card bg-surface-card p-3.5">
            <Text className="text-label font-semibold text-fg-muted">Guardrails</Text>
            {bot.guardrails.map((rule) => (
              <View
                key={rule.id}
                className="min-h-[40px] flex-row items-center justify-between gap-3"
              >
                <Text className="flex-1 text-body text-fg">{rule.label}</Text>
                <Toggle
                  on={rule.enabled}
                  accessibilityLabel={rule.label}
                  onChange={(next) => void onToggleGuardrail(rule.id, next)}
                />
              </View>
            ))}
          </View>

          <View className="gap-2">
            <Button
              variant="secondary"
              full
              testID="bot-home-pause-toggle"
              onPress={() => void onTogglePause()}
            >
              {bot.status === "paused" ? "Resume Bot" : "Pause Bot"}
            </Button>
            {confirmDelete ? (
              <View className="flex-row gap-2">
                <Button variant="secondary" full onPress={() => setConfirmDelete(false)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  full
                  testID="bot-home-delete-confirm"
                  onPress={() => void onDeleteBot()}
                >
                  Confirm delete
                </Button>
              </View>
            ) : (
              <Button
                variant="destructive"
                full
                testID="bot-home-delete-button"
                onPress={() => setConfirmDelete(true)}
              >
                Delete Bot
              </Button>
            )}
          </View>
        </View>
      ) : (
        <>
          <Segmented
            options={HOME_TABS}
            value={activeTab}
            onChange={setActiveTab}
            testID="bot-home-tabs"
          />

          {activeTab === "tasks" ? (
            <View testID="bot-home-tasks-tab" className="gap-3.5">
              {groups.needsYou.length > 0 && (
                <TaskGroup
                  label="Needs you"
                  status="attention"
                  tasks={groups.needsYou}
                  onSelectTask={onSelectTask}
                />
              )}
              {groups.inProgress.length > 0 && (
                <TaskGroup
                  label="In progress"
                  status="active"
                  tasks={groups.inProgress}
                  onSelectTask={onSelectTask}
                />
              )}
              {groups.planned.length > 0 && (
                <TaskGroup
                  label="Planned"
                  status="idle"
                  tasks={groups.planned}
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
                    <Text className="flex-1 text-body text-fg-muted">
                      {`Done ${groups.done.length}`}
                    </Text>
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
          ) : (
            <View testID="bot-home-materials-tab" className="gap-3.5">
              {/* Reverse-chronological delivery evidence */}
              <View className="gap-1.5">
                <Text className="px-1 text-label font-semibold text-fg-subtle">
                  Delivery evidence
                </Text>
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
            </View>
          )}
        </>
      )}
    </Container>
  );
}

function TaskGroup({
  label,
  status,
  tasks,
  onSelectTask,
}: {
  readonly label: string;
  readonly status: "attention" | "active" | "done" | "idle";
  readonly tasks: readonly BotTask[];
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
              accessibilityRole="button"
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

/** Two-detent (half/full screen) native bottom sheet for Bot home on phones (`IOSBotChat` `sheet=half|full`). */
export function BotHomeSheet({
  controller,
  ...props
}: BotHomePanelProps & {
  readonly controller: SheetController<void>;
}) {
  return (
    <Sheet controller={controller} size="two-detent" testID="bot-home-sheet">
      <BotHomeContent key={props.initialSettingsOpen ? "settings" : "home"} {...props} inSheet />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: 16,
    gap: 14,
    paddingBottom: 32,
  },
  gearButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  taskRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
});
