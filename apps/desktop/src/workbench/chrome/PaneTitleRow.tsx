import {
  type Accessor,
  computed,
  type ContextMenuEvent,
  type JSX,
  type Point,
  Text,
  View,
} from "nsh";
import { Button as NshButton, Input } from "nsh/base";
import type { PaneChromeSliceVm } from "sigo-native";

import type { PaneViewMode } from "../../chat/index.ts";
import {
  AgentMark,
  AttentionDot,
  Button,
  Icon,
  IconButton,
  type IconName,
  Tooltip,
} from "../../ui/index.ts";
import { type PaneDragPayload, PaneDragGhost } from "../drag/index.ts";
import { paneNote } from "./pane-chrome-model.ts";
import { type ResizeActionsFit, TITLE_ROW_INSET } from "./pane-resize.ts";
import type { PaneSpace } from "./pane-space.ts";

/** A pane that `Only this one` put out of view. It keeps running and waits here by name. */
export interface TuckedPane {
  readonly paneId: string;
  readonly title: string;
}

/** What the stage knows about a pane's surroundings (decision 0168). */
export interface PaneSurroundings {
  readonly space: Accessor<PaneSpace>;
  /** Room for the window controls and the sidebar button, on the first card only. */
  readonly leadInset: Accessor<number>;
  /** More than one pane is open here, so one of them can be shown alone. */
  readonly split: Accessor<boolean>;
  readonly tucked: Accessor<readonly TuckedPane[]>;
  readonly files: PaneFiles | null;
}

/** Files of the Space in front, a card beside the panes. */
export interface PaneFiles {
  readonly open: Accessor<boolean>;
  readonly toggle: () => void;
  readonly showChanges: () => void;
  readonly changes: Accessor<{ readonly added: number; readonly removed: number } | null>;
}

export interface PaneTitleRowProps {
  readonly paneId: string;
  readonly pane: Accessor<PaneChromeSliceVm>;
  readonly title: Accessor<string>;
  readonly offline: Accessor<boolean>;
  readonly around: PaneSurroundings;
  readonly viewMode: Accessor<PaneViewMode>;
  readonly renaming: Accessor<boolean>;
  readonly renameDraft: Accessor<string>;
  /** Keyboard Resize mode is on this pane (decision 0180). */
  readonly resizing: Accessor<boolean>;
  /** What of Cancel and Save fits in this row. */
  readonly resizeFit: Accessor<ResizeActionsFit>;
  /** Undefined while the pane cannot move (alone, zoomed or offline). */
  readonly dragPayload: Accessor<PaneDragPayload | undefined>;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onCommitRename: () => void;
  readonly onCancelRename: () => void;
  readonly onFocus: () => void;
  readonly onSetViewMode: (mode: PaneViewMode) => void;
  readonly onOpenMenu: (at?: Point) => void;
  readonly onOnlyThisOne: () => void;
  readonly onShowBeside: (paneId: string) => void;
  readonly onCancelResize: () => void;
  readonly onSaveResize: () => void;
}

function TitleTool(props: {
  readonly testID: string;
  readonly icon: IconName;
  readonly label: string;
  readonly keys?: string;
  readonly pressed?: boolean;
  readonly onPress?: () => void;
}): JSX.Element {
  return (
    <IconButton
      testID={props.testID}
      icon={props.icon}
      iconSize="md"
      tone={props.pressed ? "default" : "subtle"}
      accessibilityLabel={props.label}
      tooltip={<Tooltip>{props.keys ? `${props.label} ${props.keys}` : props.label}</Tooltip>}
      {...(props.pressed !== undefined && { pressed: props.pressed })}
      {...(props.pressed && { class: "bg-fill-selected" })}
      {...(props.onPress && { onPress: props.onPress })}
    />
  );
}

/** The two ways out of Resize mode, each with its key. They take the place of the tools. */
export function ResizeActions(props: {
  readonly paneId: string;
  readonly words: Accessor<boolean>;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}): JSX.Element {
  const size = () => (props.words() ? "px-2.5" : "px-1.5");
  return (
    <>
      <Button
        testID={`pane-resize-cancel-${props.paneId}`}
        size="sm"
        variant="ghost"
        class={`h-[26px] rounded-(--radius-capsule) ${size()}`}
        accessibilityLabel="Cancel resize"
        onPress={props.onCancel}
      >
        {() => (props.words() ? <Text class="select-none text-fg-muted">Cancel</Text> : null)}
        <Text class="select-none text-(--text-caption) text-fg-subtle">esc</Text>
      </Button>
      <Button
        testID={`pane-resize-save-${props.paneId}`}
        size="sm"
        class={`h-[26px] rounded-(--radius-capsule) bg-fill-strong ${size()}`}
        accessibilityLabel="Save size"
        onPress={props.onSave}
      >
        {() => (props.words() ? <Text class="select-none font-medium">Save</Text> : null)}
        <Text class="select-none text-(--text-caption) text-fg-subtle">↵</Text>
      </Button>
    </>
  );
}

/**
 * 44px title row of a pane card (`PaneCard.dc.html`, `DeskPaneName.dc.html`, decision 0168).
 *
 * There is no top bar, so each card says what it is. The name is a button: it focuses the pane,
 * and on the focused pane it opens the menu. The icon and name also move the pane (decision
 * 0082); the empty part of the row moves the window. Only the focused pane has tools.
 */
export function PaneTitleRow(props: PaneTitleRowProps) {
  const focused = computed(() => props.pane().focused);
  const resizeWords = computed(() => props.resizeFit() === "words");
  const place = computed(() => {
    if (!focused()) return "";
    if (props.resizing()) return resizeWords() ? "Resizing" : "";
    const { name, computer } = props.around.space();
    const pane = props.pane();
    const machine = pane.isRemoteMachine ? (pane.machineName?.trim() ?? "") : "";
    return [name, machine || computer].filter(Boolean).join(" · ");
  });
  const agent = computed(() => props.pane().programKey ?? props.pane().programName ?? null);
  const quiet = computed(() => props.pane().exited || props.offline());
  const needsYou = computed(() => !focused() && props.pane().agentState === "Needs you");
  const note = computed(() => (props.resizing() ? "" : paneNote(props.pane())));
  /** What belongs to the focused pane; Resize mode has only its two ways out there. */
  const tools = computed(() => focused() && !props.resizing());
  const viewer = computed(() => (tools() ? props.pane().viewerPresence.trim() : ""));

  const openMenu = (at?: Point) => {
    if (!props.resizing()) props.onOpenMenu(at);
  };
  const pressName = () => {
    if (focused()) openMenu();
    else props.onFocus();
  };

  return (
    <View
      testID={`pane-title-row-${props.paneId}`}
      class="h-11 shrink-0 flex-row items-center gap-1 pr-2 select-none"
      style={{ paddingLeft: props.around.leadInset() || TITLE_ROW_INSET }}
      desktop={{ windowDrag: true }}
      onContextMenu={(event: ContextMenuEvent) => openMenu(event.pagePosition)}
    >
      <View
        class={`relative min-w-0 shrink ${props.resizing() ? "overflow-hidden" : ""}`}
        desktop={{ windowDrag: false }}
      >
        <View
          testID={`pane-drag-handle-${props.paneId}`}
          class="min-w-0"
          dragValue={props.renaming() || props.resizing() ? undefined : props.dragPayload()}
          dragPreview={
            <PaneDragGhost
              title={props.title()}
              agentKey={agent()}
              isAgent={props.pane().isAgent}
            />
          }
        >
          <NshButton
            testID={`pane-title-button-${props.paneId}`}
            class="h-[30px] min-w-0 px-2 flex-row items-center gap-2 rounded-(--radius-row) corner-squircle cursor-default hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus"
            accessibilityLabel={
              focused()
                ? `${props.title()}, menu`
                : needsYou()
                  ? `${props.title()}, needs you`
                  : props.title()
            }
            hasPopup={focused()}
            onPress={pressName}
          >
            <AgentMark
              testID={`pane-agent-mark-${props.paneId}`}
              agent={agent()}
              fallback={props.pane().isAgent ? "agent" : "shell"}
              size="md"
            />
            {() =>
              props.resizing() && !resizeWords() ? null : (
                <Text
                  testID={`pane-title-${props.paneId}`}
                  class={`min-w-0 shrink truncate text-(--text-body) select-none ${focused() && !quiet() ? "text-fg" : "text-fg-muted"} ${focused() ? "font-medium" : ""} ${props.renaming() ? "opacity-0" : ""}`}
                >
                  {props.title()}
                </Text>
              )
            }
            {() =>
              focused() && !props.renaming() ? (
                <>
                  <Text
                    testID={`pane-place-${props.paneId}`}
                    class="shrink-0 text-(--text-body) text-fg-subtle select-none"
                  >
                    {place()}
                  </Text>
                  {() =>
                    props.resizing() ? null : (
                      <Icon name="chevron-down" size="xs" tone="subtle" class="-ml-[3px]" />
                    )
                  }
                </>
              ) : null
            }
          </NshButton>
        </View>
        {() =>
          props.renaming() ? (
            // The name keeps its place and the field opens over it (decision 0144).
            <View
              testID={`pane-rename-slot-${props.paneId}`}
              class="absolute inset-0 pl-[27px] flex-row items-center"
            >
              <Input
                testID={`pane-rename-input-${props.paneId}`}
                value={props.renameDraft()}
                accessibilityLabel="Rename"
                autoFocus
                submitBehavior="submit"
                class="h-6 min-w-[160px] max-w-[420px] flex-1 px-[5px] text-(--text-body) font-medium text-fg bg-fill-regular rounded-(--radius-inner) corner-squircle border border-line-well-focus"
                onChange={({ value }: { value: string }) => props.onRenameDraftChange(value)}
                onSubmit={props.onCommitRename}
                onBlur={props.onCommitRename}
                onKeyPress={({ key }: { key: string }) => {
                  if (key === "Escape") props.onCancelRename();
                }}
              />
            </View>
          ) : null
        }
      </View>

      {() =>
        needsYou() ? (
          <AttentionDot
            testID={`pane-needs-you-${props.paneId}`}
            class="mx-0.5"
            accessibilityLabel="Needs you"
          />
        ) : null
      }
      <View class="flex-1 h-full min-w-0" />
      {() =>
        note() ? (
          <Text
            testID={`pane-note-${props.paneId}`}
            class="shrink-0 mr-1.5 text-(--text-label) text-fg-subtle select-none"
          >
            {note()}
          </Text>
        ) : null
      }

      <View class="shrink-0 flex-row items-center gap-1" desktop={{ windowDrag: false }}>
        {() =>
          props.resizing() && props.resizeFit() !== "below" ? (
            <ResizeActions
              paneId={props.paneId}
              words={resizeWords}
              onCancel={props.onCancelResize}
              onSave={props.onSaveResize}
            />
          ) : null
        }
        <Each of={tools() ? props.around.tucked() : []} key={(pane) => pane.paneId}>
          {(pane) => (
            <NshButton
              testID={`pane-tucked-${pane().paneId}`}
              class="h-6 max-w-[160px] px-[9px] items-center justify-center rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover cursor-default focus-visible:outline-2 focus-visible:outline-line-focus"
              tooltip={<Tooltip>Show beside</Tooltip>}
              accessibilityLabel={`Show ${pane().title} beside`}
              onPress={() => props.onShowBeside(pane().paneId)}
            >
              <Text class="truncate text-(--text-label) text-fg-muted select-none">
                {pane().title}
              </Text>
            </NshButton>
          )}
        </Each>
        {() =>
          viewer() ? (
            <View
              testID={`pane-viewer-${props.paneId}`}
              role="image"
              accessible={true}
              accessibilityLabel={viewer()}
              tooltip={<Tooltip>{viewer()}</Tooltip>}
              class="w-7 h-7 items-center justify-center"
            >
              <Icon name="smartphone" size="md" tone="subtle" />
            </View>
          ) : null
        }
        {() =>
          tools() && props.around.split() ? (
            <TitleTool
              testID={`pane-only-this-${props.paneId}`}
              icon="maximize-2"
              label="Only this one"
              keys="⇧⌘↵"
              onPress={props.onOnlyThisOne}
            />
          ) : null
        }
        {() => {
          if (!tools() || !props.pane().chatAvailable) return null;
          const chat = props.viewMode() === "chat";
          return (
            <TitleTool
              testID={`pane-view-toggle-${props.paneId}`}
              icon={chat ? "terminal" : "message-circle"}
              label={chat ? "Show terminal" : "Show chat"}
              onPress={() => props.onSetViewMode(chat ? "terminal" : "chat")}
            />
          );
        }}
        {() => {
          const { files } = props.around;
          return tools() && files ? (
            <TitleTool
              testID={`pane-files-${props.paneId}`}
              icon="panel-right"
              label="Files"
              keys="⇧⌘E"
              pressed={files.open()}
              onPress={files.toggle}
            />
          ) : null;
        }}
      </View>
    </View>
  );
}
