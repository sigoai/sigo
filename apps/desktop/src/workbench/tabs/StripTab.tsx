import { type Accessor, computed, type Point, signal, Text, View, type ViewRef } from "nsh";
import { Button as NshButton, Input, Tab as NshTab } from "nsh/base";
import type { TabItemSliceVm } from "sigo-native";

import {
  AGENT_STATE_WORDS,
  AgentMark,
  agentMarkState,
  CutText,
  CutTooltip,
  Icon,
  StateMark,
  Tooltip,
} from "../../ui/index.ts";
import {
  isTabDragPayload,
  TAB_MIN_WIDTH,
  type TabDragPayload,
  tabMark,
} from "./tab-strip-model.ts";

/** A tab reports presses without their click count, so two within this time are a double-click. */
const DOUBLE_CLICK_MS = 350;

function nowMs(): number {
  return Date.now();
}

/** Where a tab is in its list. */
export interface TabFrame {
  readonly x: number;
  readonly width: number;
}

export interface StripTabProps {
  readonly tab: Accessor<TabItemSliceVm>;
  readonly spaceId: Accessor<string>;
  readonly minWidth: Accessor<number>;
  readonly maxWidth: Accessor<number>;
  readonly renaming: Accessor<boolean>;
  /** The key that goes to it, while Command is held. */
  readonly shortcutKey: Accessor<string | null>;
  readonly onSelect: () => void;
  readonly onClose: () => void;
  readonly onStartRename: () => void;
  readonly onRename: (name: string) => void;
  readonly onCancelRename: () => void;
  readonly onMenu: (at: Point) => void;
  readonly onDropTab: (draggedId: string, after: boolean) => void;
  /** Its place in the list, once laid out. The light goes to that of the front tab. */
  readonly frame: Accessor<TabFrame | undefined>;
  readonly onFrame: (frame: TabFrame) => void;
  readonly slotRef?: (ref: ViewRef | null) => void;
}

/** The name keeps its place and the field opens over it (decision 0144). */
function RenameField(props: {
  readonly name: string;
  readonly onSave: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const draft = signal(props.name);
  return (
    <View class="absolute inset-y-0 left-[27px] right-1 flex-row items-center">
      <Input
        testID="tab-rename-input"
        value={draft()}
        accessibilityLabel="Rename"
        autoFocus
        selectTextOnFocus
        submitBehavior="submit"
        class="h-[22px] min-w-0 flex-1 px-[3px] text-(--text-label) font-medium text-fg bg-surface-ground rounded-(--radius-inner) corner-squircle border border-line-well-focus"
        onChange={({ value }: { value: string }) => draft.set(value)}
        onSubmit={() => props.onSave(draft())}
        onBlur={() => props.onSave(draft())}
        onKeyPress={({ key }: { key: string }) => {
          if (key === "Escape") props.onCancel();
        }}
      />
    </View>
  );
}

/** One tab of the strip (`DeskShell.dc.html`, decision 0179): agent icon, name and state. */
export function StripTab(props: StripTabProps) {
  const front = computed(() => props.tab().active);
  const pressedAt = signal(0);
  const hovered = signal(false);
  const nameCut = signal(false);
  const dropSide = signal<"before" | "after" | null>(null);
  const mark = computed(() => tabMark(props.tab()));
  // It reads all the tabs, and most of their changes leave the key and so the icon as they are.
  const shortcutKey = computed(() => props.shortcutKey());
  const closable = computed(() => (front() || hovered()) && !props.renaming());
  // The mark and the close button have one place, so a tab is as wide behind as in front and nothing
  // moves when another one comes to the front. Only the front one that works shows both.
  const shownMark = computed(() => (props.renaming() || (closable() && !front()) ? null : mark()));
  const label = computed(() => {
    const state = agentMarkState(props.tab().program.agentState);
    const { title } = props.tab();
    return state && state !== "idle"
      ? `${title}, ${AGENT_STATE_WORDS[state].toLowerCase()}`
      : title;
  });
  const nameColor = () => {
    if (!props.tab().available) return "text-fg-subtle";
    const strong = front() || props.tab().unread || mark() === "needs";
    return strong ? "text-fg" : "text-fg-muted group-hover:text-fg";
  };
  const takesDrop = (value: unknown): value is TabDragPayload =>
    isTabDragPayload(value) && value.spaceId === props.spaceId() && value.tabId !== props.tab().id;

  return (
    <View
      ref={(view) => props.slotRef?.(view)}
      testID={`tab-slot-${props.tab().id}`}
      class="group relative min-w-0 shrink"
      style={{
        maxWidth: props.maxWidth(),
        minWidth: props.renaming() ? Math.max(props.minWidth(), TAB_MIN_WIDTH) : props.minWidth(),
        ...(props.minWidth() > 0 && props.minWidth() === props.maxWidth() && { flexShrink: 0 }),
        // The field takes its room from the name, so the tabs beside it stay.
        ...(props.renaming() && {
          width: props.frame()?.width ?? "auto",
          flexShrink: 0,
        }),
      }}
      desktop={{ windowDrag: false }}
      tooltip={<CutTooltip placement="bottom" cut={nameCut()} text={props.tab().title} />}
      dragValue={
        props.renaming()
          ? undefined
          : ({ kind: "sigo-tab", spaceId: props.spaceId(), tabId: props.tab().id } as const)
      }
      canDrop={takesDrop}
      onDragOver={(event) => dropSide.set(event.x < event.width / 2 ? "before" : "after")}
      onDragLeave={() => dropSide.set(null)}
      onDrop={(event) => {
        dropSide.set(null);
        if (takesDrop(event.value)) {
          props.onDropTab(event.value.tabId, event.x >= event.width / 2);
        }
      }}
      onLayout={({ bounds }) => props.onFrame({ x: bounds.origin.x, width: bounds.size.width })}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onAuxClick={(event) => {
        if (event.button === "middle") props.onClose();
      }}
      onContextMenu={(event) => props.onMenu(event.pagePosition)}
    >
      {/* A tab comes to the front as the button goes down: nobody waits for their own finger. */}
      <View
        onTouchStart={() => {
          if (!front() && !props.renaming()) props.onSelect();
        }}
      >
        <NshTab
          testID={`tab-${props.tab().id}`}
          selected={front()}
          accessibilityLabel={label()}
          class={`w-full h-[30px] pl-2.5 flex-row items-center gap-[7px] rounded-(--radius-row) corner-squircle border-[0.5px] cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus ${shownMark() && !front() ? "pr-[9px]" : "pr-[28px]"} ${front() ? "bg-surface-pane border-line" : "border-transparent hover:bg-fill-hover"}`}
          onPress={() => {
            const again = nowMs() - pressedAt() < DOUBLE_CLICK_MS;
            pressedAt.set(again ? 0 : nowMs());
            if (again) props.onStartRename();
            else if (!front()) props.onSelect();
          }}
        >
          {/* The key takes the place of the icon, so no tab moves and the state stays in view. */}
          {() => {
            const key = shortcutKey();
            return key ? (
              <View class="w-3.5 h-4 shrink-0 items-center justify-center">
                <Text
                  testID={`tab-key-${props.tab().id}`}
                  class="text-(--text-label) font-semibold tabular-nums text-fg"
                >
                  {key}
                </Text>
              </View>
            ) : (
              <AgentMark
                agent={props.tab().program.programKey ?? null}
                fallback={props.tab().program.isAgent ? "agent" : "shell"}
                size="sm"
              />
            );
          }}
          <CutText
            text={props.tab().title}
            class={`min-w-0 flex-1 truncate text-(--text-label) font-medium ${nameColor()} ${props.renaming() ? "opacity-0" : ""}`}
            hovered={hovered()}
            onCut={(cut) => nameCut.set(cut)}
          />
          {() => {
            const state = shownMark();
            return state ? (
              <View class={front() ? "" : "ml-1"}>
                <StateMark testID={`tab-mark-${props.tab().id}`} state={state} labelled />
              </View>
            ) : null;
          }}
        </NshTab>
      </View>
      {() =>
        closable() ? (
          <NshButton
            testID={`tab-close-${props.tab().id}`}
            class="absolute top-[5px] right-[5px] w-5 h-5 items-center justify-center rounded-(--radius-inner) corner-squircle cursor-default hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus"
            accessibilityLabel={`Close ${props.tab().title}`}
            tooltip={<Tooltip placement="bottom">{front() ? "Close ⌘W" : "Close"}</Tooltip>}
            onPress={props.onClose}
          >
            <Icon name="x" size="xs" tone="subtle" />
          </NshButton>
        ) : null
      }
      {() =>
        props.renaming() ? (
          <RenameField
            name={props.tab().explicitName ?? props.tab().title}
            onSave={props.onRename}
            onCancel={props.onCancelRename}
          />
        ) : null
      }
      {() =>
        dropSide() ? (
          <View
            testID="tab-drop-line"
            class={`absolute inset-y-0 w-0.5 rounded-(--radius-capsule) bg-accent ${dropSide() === "before" ? "-left-[2px]" : "-right-[2px]"}`}
          />
        ) : null
      }
    </View>
  );
}
