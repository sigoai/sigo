import {
  type Accessor,
  computed,
  type ContextMenuEvent,
  type Point,
  type PressEvent,
  signal,
  Text,
  View,
} from "nsh";
import { Input } from "nsh/base";

import { type PaneViewMode, PaneViewToggle } from "../../chat/index.ts";
import { AgentMark, Button, Icon, IconButton } from "../../ui/index.ts";
import { activePaneDrag, type PaneDragPayload, PaneDragGhost } from "../drag/index.ts";
import type { PaneFocusSurface } from "./pane-chrome-model.ts";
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
  /** Card surface token behind the header; the grip paints it so long titles never show through. */
  readonly surface: Accessor<PaneFocusSurface>;
  readonly renaming: Accessor<boolean>;
  readonly renameDraft: Accessor<string>;
  /** Keyboard Resize mode is on this pane (Decision 0179). */
  readonly resizing: Accessor<boolean>;
  /** The pane is too narrow for the words of the mode; only the keys show. */
  readonly resizeTight: Accessor<boolean>;
  /** Optional pane drag payload; undefined disables drag initiation (solo / zoomed / offline). */
  readonly dragPayload?: Accessor<PaneDragPayload | undefined>;
  /** Optional override forcing the drag grip into a board state (used by design fixtures). */
  readonly gripOverride?: Accessor<PaneGripPreview | undefined>;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onStartRename: () => void;
  readonly onCommitRename: () => void;
  readonly onCancelRename: () => void;
  readonly onFocus: () => void;
  readonly onSetViewMode: (mode: PaneViewMode) => void;
  readonly onOpenMenu: (at?: Point) => void;
  readonly onCancelResize: () => void;
  readonly onSaveResize: () => void;
}

/** Forced drag grip appearance for design fixtures: shown at rest, or highlighted as under the pointer. */
export type PaneGripPreview = "rest" | "hover";

/** The two ways out of Resize mode, each with its key. */
function ResizeActions(props: {
  readonly paneId: string;
  readonly tight: Accessor<boolean>;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}) {
  return (
    <>
      <Button
        testID={`pane-resize-cancel-${props.paneId}`}
        size="sm"
        variant="ghost"
        accessibilityLabel="Cancel resize"
        onPress={props.onCancel}
      >
        {() => (props.tight() ? null : <Text class="select-none text-fg-muted">Cancel</Text>)}
        <Text class="select-none text-(--text-caption) text-fg-subtle">esc</Text>
      </Button>
      <Button
        testID={`pane-resize-save-${props.paneId}`}
        size="sm"
        accessibilityLabel="Save size"
        onPress={props.onSave}
      >
        {() => (props.tight() ? null : <Text class="select-none">Save</Text>)}
        <Text class="select-none text-(--text-caption) text-fg-subtle">↵</Text>
      </Button>
    </>
  );
}

/**
 * 32px persistent pane header row (`PaneCard.dc.html`, `DeskPaneName.dc.html`, Decision 0115).
 * Always rendered even on solo panes; supports double-click inline rename, right-click native
 * context menu, priority-truncated subtitle, real Inbox status badge, conditional `Terminal | Chat`
 * switch, header-hover drag grip (highlighted with an open-hand cursor), and `...` native menu trigger.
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
    () =>
      !props.solo() &&
      !props.zoomed() &&
      !props.offline() &&
      !props.renaming() &&
      !props.resizing(),
  );

  const activeDragValue = computed(() => (canDrag() ? props.dragPayload?.() : undefined));

  const headerHovered = signal(false);
  const gripHovered = signal(false);
  // Keep the grip mounted while it is the drag source, even after the pointer
  // leaves the header: unmounting the source view cancels NSH's active drag.
  const paneDragging = computed(() => activePaneDrag()?.paneId === props.paneId);

  const showGrip = computed(
    () =>
      (props.gripOverride?.() !== undefined || headerHovered() || paneDragging()) &&
      !props.solo() &&
      !props.zoomed() &&
      !props.offline() &&
      !props.resizing(),
  );
  const tightResize = computed(() => props.resizing() && props.resizeTight());
  const subtitle = computed(() => (props.resizing() ? "Resizing" : props.subtitle()));

  // Only the icon tint needs JS; the hover fill itself is a native `hover:` style.
  const gripHighlighted = computed(() => props.gripOverride?.() === "hover" || gripHovered());

  const renderDragGhost = () => (
    <PaneDragGhost title={props.title()} agentKey={props.agentKey()} isAgent={props.isAgent()} />
  );

  return (
    <View
      testID={`pane-chrome-header-${props.paneId}`}
      class="relative h-8 flex-row items-center justify-between gap-2 px-2.5 border-b border-line-hair select-none"
      onContextMenu={handleContextMenu}
      onMouseEnter={() => headerHovered.set(true)}
      onMouseLeave={() => {
        headerHovered.set(false);
        gripHovered.set(false);
      }}
    >
      <View
        testID={`pane-drag-handle-${props.paneId}`}
        class="flex-row items-center gap-1.5 min-w-0 flex-1 h-full"
        dragValue={activeDragValue()}
        dragPreview={renderDragGhost()}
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
              {() =>
                tightResize() ? null : (
                  <Text
                    testID={`pane-title-${props.paneId}`}
                    class="text-(--text-body-sm) font-medium text-fg shrink-0 select-none"
                  >
                    {props.title()}
                  </Text>
                )
              }
              {() => {
                const sub = subtitle();
                if (sub.length === 0 || tightResize()) return null;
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

      <View
        class="absolute inset-0 items-center justify-center pointer-events-none"
        style={{ visibility: showGrip() ? "visible" : "hidden" }}
      >
        <View
          class={`pointer-events-auto rounded-(--radius-inner) corner-squircle bg-${props.surface()}`}
        >
          <View
            testID={`pane-drag-grip-${props.paneId}`}
            role="image"
            accessibilityLabel="Drag to move pane"
            class={`w-6 h-[18px] items-center justify-center rounded-(--radius-inner) corner-squircle cursor-grab hover:bg-fill-hover active:bg-fill-selected ${props.gripOverride?.() === "hover" ? "bg-fill-hover" : ""}`}
            dragValue={activeDragValue()}
            dragPreview={renderDragGhost()}
            onPress={props.onFocus}
            onMouseEnter={() => gripHovered.set(true)}
            onMouseLeave={() => gripHovered.set(false)}
          >
            <Icon name="grip-horizontal" size="md" tone={gripHighlighted() ? "default" : "muted"} />
          </View>
        </View>
      </View>

      <View class="flex-row items-center gap-1.5 shrink-0">
        {() =>
          props.resizing() ? (
            <ResizeActions
              paneId={props.paneId}
              tight={props.resizeTight}
              onCancel={props.onCancelResize}
              onSave={props.onSaveResize}
            />
          ) : (
            <>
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
            </>
          )
        }
      </View>
    </View>
  );
}
