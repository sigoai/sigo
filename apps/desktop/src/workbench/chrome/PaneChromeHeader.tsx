import {
  type Accessor,
  computed,
  type ContextMenuEvent,
  type Point,
  type PressEvent,
  Text,
  View,
} from "nsh";
import { Input } from "nsh/base";

import { type PaneViewMode, PaneViewToggle } from "../../chat/index.ts";
import { AgentMark, Icon, IconButton } from "../../ui/index.ts";
import { type PaneDragPayload, PaneDragGhost } from "../drag/index.ts";
import { PaneStatusBadge } from "./PaneStatusBadge.tsx";

export interface PaneChromeHeaderProps {
  readonly paneId: string;
  readonly title: Accessor<string>;
  readonly subtitle: Accessor<string>;
  readonly agentKey: Accessor<string | null>;
  readonly isAgent: Accessor<boolean>;
  readonly agentState: Accessor<string | null>;
  readonly exited: Accessor<boolean>;
  readonly offline: Accessor<boolean>;
  readonly reducedMotion: Accessor<boolean>;
  readonly chatAvailable: Accessor<boolean>;
  readonly viewMode: Accessor<PaneViewMode>;
  readonly theme: Accessor<string>;
  readonly solo: Accessor<boolean>;
  readonly zoomed: Accessor<boolean>;
  readonly hovered: Accessor<boolean>;
  readonly renaming: Accessor<boolean>;
  readonly renameDraft: Accessor<string>;
  /** Optional pane drag payload; undefined disables drag initiation (solo / zoomed / offline). */
  readonly dragPayload?: Accessor<PaneDragPayload | undefined>;
  /** Optional override forcing the centered hover drag grip visible (used by design fixtures). */
  readonly showGripOverride?: Accessor<boolean>;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onStartRename: () => void;
  readonly onCommitRename: () => void;
  readonly onCancelRename: () => void;
  readonly onFocus: () => void;
  readonly onSetViewMode: (mode: PaneViewMode) => void;
  readonly onOpenMenu: (at?: Point) => void;
}

/**
 * 32px persistent pane header row (`PaneCard.dc.html`, `DeskPaneName.dc.html`, Decision 0115).
 * Always rendered even on solo panes; supports double-click inline rename, right-click native
 * context menu, priority-truncated subtitle, real Inbox status badge, conditional `Terminal | Chat`
 * switch, hover drag grip, and `...` native menu trigger.
 */
export function PaneChromeHeader(props: PaneChromeHeaderProps) {
  const handleTitlePress = (event: PressEvent) => {
    if (event.clickCount >= 2) {
      props.onStartRename();
      return;
    }
    props.onFocus();
  };

  const handleContextMenu = (event: ContextMenuEvent) => {
    props.onOpenMenu(event.pagePosition);
  };

  const canDrag = computed(
    () => !props.solo() && !props.zoomed() && !props.offline() && !props.renaming(),
  );

  const activeDragValue = computed(() => (canDrag() ? props.dragPayload?.() : undefined));

  const showGrip = computed(
    () =>
      (Boolean(props.showGripOverride?.()) || props.hovered()) &&
      !props.solo() &&
      !props.zoomed() &&
      !props.offline(),
  );

  return (
    <View
      testID={`pane-chrome-header-${props.paneId}`}
      class="relative h-8 flex-row items-center justify-between gap-2 px-2.5 border-b border-line-hair select-none"
      onContextMenu={handleContextMenu}
    >
      <View
        testID={`pane-drag-handle-${props.paneId}`}
        class="flex-row items-center gap-1.5 min-w-0 flex-1 h-full"
        dragValue={activeDragValue()}
        dragPreview={
          <PaneDragGhost
            title={props.title()}
            agentKey={props.agentKey()}
            isAgent={props.isAgent()}
          />
        }
        onPress={props.onFocus}
      >
        <AgentMark
          testID={`pane-agent-mark-${props.paneId}`}
          agent={props.agentKey()}
          fallback={props.isAgent() ? "agent" : "shell"}
          size="sm"
        />

        {() =>
          props.renaming() ? (
            <View
              testID={`pane-rename-slot-${props.paneId}`}
              class="min-w-[120px] max-w-[320px] flex-1"
            >
              <Input
                testID={`pane-rename-input-${props.paneId}`}
                value={props.renameDraft()}
                placeholder="Rename pane"
                accessibilityLabel="Rename pane"
                autoFocus
                submitBehavior="submit"
                class="h-6 px-1.5 text-(--text-body-sm) text-fg bg-surface-card rounded-(--radius-inner) corner-squircle border border-line-focus"
                onChange={({ value }: { value: string }) => props.onRenameDraftChange(value)}
                onSubmit={props.onCommitRename}
                onBlur={props.onCommitRename}
                onKeyPress={({ key }: { key: string }) => {
                  if (key === "Escape") {
                    props.onCancelRename();
                  }
                }}
              />
            </View>
          ) : (
            <View
              testID={`pane-title-button-${props.paneId}`}
              role="button"
              accessible={true}
              accessibilityLabel={`Pane ${props.title()}. Double-click to rename`}
              class="flex-row items-center gap-1.5 min-w-0 flex-1 cursor-default"
              onPress={handleTitlePress}
            >
              <Text
                testID={`pane-title-${props.paneId}`}
                class="text-(--text-body-sm) font-medium text-fg shrink-0 select-none"
              >
                {props.title()}
              </Text>
              {() => {
                const sub = props.subtitle();
                if (sub.length === 0) return null;
                return (
                  <Text
                    testID={`pane-subtitle-${props.paneId}`}
                    class="text-(--text-caption) text-fg-subtle truncate min-w-0 shrink select-none"
                  >
                    {sub}
                  </Text>
                );
              }}
            </View>
          )
        }

        <PaneStatusBadge
          paneId={props.paneId}
          agentState={props.agentState}
          exited={props.exited}
          offline={props.offline}
          reducedMotion={props.reducedMotion}
        />
      </View>

      {() =>
        showGrip() ? (
          <View
            testID={`pane-drag-grip-${props.paneId}`}
            role="image"
            accessibilityLabel="Drag to move pane"
            class="absolute inset-0 items-center justify-center pointer-events-none"
          >
            <View class="w-[40px] h-[18px] items-center justify-center rounded-(--radius-capsule) bg-surface-card border border-line-hair overflow-hidden">
              <View class="w-full h-full items-center justify-center bg-fill-regular">
                <Icon name="more-horizontal" size="md" tone="muted" />
              </View>
            </View>
          </View>
        ) : null
      }

      <View class="flex-row items-center gap-1.5 shrink-0">
        {() =>
          props.chatAvailable() ? (
            <PaneViewToggle
              paneId={props.paneId}
              mode={props.viewMode}
              theme={props.theme}
              onChange={props.onSetViewMode}
            />
          ) : null
        }

        <IconButton
          testID={`pane-menu-trigger-${props.paneId}`}
          icon="more-horizontal"
          size="sm"
          variant="ghost"
          tone="muted"
          accessibilityLabel="Pane menu"
          onPress={() => props.onOpenMenu()}
        />
      </View>
    </View>
  );
}
