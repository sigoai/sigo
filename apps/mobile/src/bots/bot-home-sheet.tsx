// Bot Home panel content (Decisions 0051 & 0053, board IOSBotChat sheet=half|full).
// Hosted inside a two-detent Sheet on phone (`size="two-detent"`) and a collapsible right column on iPad (`IPadSplit`).
import type {
  BotAutonomyLevel,
  BotDocument,
  BotDocumentKind,
  BotSummary,
  LocalTask,
  LocalTaskHome,
} from "@sigo/bots/contract";
import type {
  FreshStart,
  LivePreviewTarget,
  ReviewChangesRef,
  UnreadTasks,
} from "@sigo/bots/headless";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  BotAvatar,
  Icon,
  Segmented,
  Sheet,
  SheetScrollView,
  type SheetController,
} from "../ui/index.ts";
import { BotHomeSettings } from "./bot-home-settings.tsx";
import { botHomeStyles as styles } from "./bot-home-styles.ts";
import { BotHomeMaterialsTab, BotHomeTasksTab } from "./bot-home-tab-content.tsx";
import { LocalTaskDetails, type LocalTaskDetailsPlace } from "./local-task-details.tsx";

type HomeTab = "tasks" | "materials";

const HOME_TABS = [
  { value: "tasks", label: "Tasks" },
  { value: "materials", label: "Materials" },
] as const;

export interface BotHomePanelProps {
  readonly bot: BotSummary;
  readonly now: number;
  readonly home: LocalTaskHome;
  /** Undefined until they are read. */
  readonly tasks: readonly LocalTask[] | undefined;
  readonly taskPlace: LocalTaskDetailsPlace;
  readonly unread?: UnreadTasks | undefined;
  readonly openTask: (taskId: string) => (() => void) | undefined;
  readonly documents: readonly BotDocument[];
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  /** Undefined while the computer cannot be reached. */
  readonly onOpenPreview?: ((target: LivePreviewTarget) => void) | undefined;
  readonly onSaveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
  readonly freshStart: FreshStart;
  readonly onFreshStarted: () => void;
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
  /** The `Connectors` section below it (ADR-0110). */
  readonly connectors?: ReactNode;
}

export function BotHomeContent({
  bot,
  now,
  home,
  tasks,
  taskPlace,
  unread,
  openTask,
  documents,
  onOpenChanges,
  onOpenPreview,
  onSaveDocument,
  freshStart,
  onFreshStarted,
  onUpdateAutonomy,
  onToggleGuardrail,
  onTogglePause,
  onDeleteBot,
  inSheet = false,
  settingsOpen: settingsOpenProp,
  onSettingsOpenChange,
  initialSettingsOpen = false,
  modelSettings,
  connectors,
}: BotHomePanelProps) {
  const colors = useThemeColors();
  const [activeTab, setActiveTab] = useState<HomeTab>("tasks");
  const [detailsOf, setDetailsOf] = useState<string>();
  // A Task that is over goes back to the list by itself.
  const detailed = tasks?.find(
    ({ id, state }) => id === detailsOf && state !== "done" && state !== "canceled",
  );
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
  const statusSummary = [
    bot.inProgressCount > 0
      ? `${bot.inProgressCount} ${bot.inProgressCount === 1 ? "task" : "tasks"} running`
      : bot.status === "paused"
        ? "Paused"
        : "Idle",
    bot.runtime === "cloud" ? "cloud" : "local",
  ].join(" · ");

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
        <BotHomeSettings
          bot={bot}
          modelSettings={modelSettings}
          connectors={connectors}
          freshStart={freshStart}
          onFreshStarted={onFreshStarted}
          onUpdateAutonomy={onUpdateAutonomy}
          onToggleGuardrail={onToggleGuardrail}
          onTogglePause={onTogglePause}
          onDeleteBot={onDeleteBot}
        />
      ) : detailed ? (
        <LocalTaskDetails
          key={detailed.id}
          task={detailed}
          botName={bot.name}
          now={now}
          place={taskPlace}
          onClose={() => setDetailsOf(undefined)}
        />
      ) : (
        <>
          <Segmented
            options={HOME_TABS}
            value={activeTab}
            onChange={setActiveTab}
            testID="bot-home-tabs"
          />

          {activeTab === "tasks" ? (
            <BotHomeTasksTab
              home={home}
              unread={unread}
              openTask={openTask}
              openDetails={setDetailsOf}
            />
          ) : (
            <BotHomeMaterialsTab
              documents={documents}
              results={home.results}
              now={now}
              onOpenChanges={onOpenChanges}
              onOpenPreview={onOpenPreview}
              onSaveDocument={onSaveDocument}
            />
          )}
        </>
      )}
    </Container>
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
