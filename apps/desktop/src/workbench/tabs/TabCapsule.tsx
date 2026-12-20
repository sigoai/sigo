import {
  type Accessor,
  computed,
  effect,
  type InputRef,
  reduceMotion,
  signal,
  Text,
  View,
  type ViewRef,
} from "nsh";
import { Input } from "nsh/base";
import type { TabItemSliceVm } from "sigo-native";

import { AgentMark, Icon, StatusBadgeDot, Tab } from "../../ui/index.ts";
import {
  activeTabDropHighlight,
  beginPaneDragSession,
  clearPaneDragSession,
  isPaneDragPayload,
  type PaneDragPayload,
} from "../drag/index.ts";
import {
  isTabDragPayload,
  resolveTabStatusBadge,
  type TabDragPayload,
  type TabStripLayout,
} from "./tab-bar-model.ts";

const DOUBLE_CLICK_WINDOW_MS = 350;

export interface TabCapsuleProps {
  readonly tab: Accessor<TabItemSliceVm>;
  readonly spaceId: Accessor<string>;
  readonly stripLayout: Accessor<TabStripLayout>;
  readonly renaming: Accessor<boolean>;
  readonly onSelect: (tabId: string) => void;
  readonly onClose: (tabId: string) => void;
  readonly onBeginRename: (tabId: string) => void;
  readonly onCommitRename: (tabId: string, nextName: string) => Promise<void> | void;
  readonly onCancelRename: () => void;
  readonly onContextMenu: (tabId: string, at?: { x: number; y: number }) => void;
  readonly onDropReorder: (
    draggedTabId: string,
    targetTabId: string,
    dropX: number,
    targetWidth: number,
  ) => void;
  /** Optional callback invoked when a pane is dropped onto this tab capsule (`SIGO-1110`). */
  readonly onDropPaneToTab?: (payload: PaneDragPayload, targetTabId: string) => void;
  /** Optional ref registration for one-shot TabBar drop-rect measurement at drag start. */
  readonly onRegisterCapsuleRef?: (tabId: string, ref: ViewRef | null) => void;
}

/**
 * Single 32px capsule tab (`DeskShell.dc.html`, Decision 0084, `SIGO-1107`).
 *
 * - Uniform font weight 500 so selecting a tab never reflows the strip.
 * - Leading 16px brand/shell icon with a 7px knockout status badge for `Needs you` / `In progress`.
 * - Close button (`x`) rendered only on the active tab.
 * - Middle-click closes (keeping terminal running), double-click renames inline,
 *   drag-and-drop reorders within the active Space, and right-click opens a native `NSMenu`.
 */
function nowMs(): number {
  return Date.now();
}

export function TabCapsule(props: TabCapsuleProps) {
  const draftName = signal("");
  const dragOverEdge = signal<"before" | "after" | null>(null);
  const paneDropHovered = signal(false);
  const capsuleRef = signal<ViewRef | null>(null);
  const inputRef = signal<InputRef | null>(null);
  const lastPressMs = signal(0);

  const tabId = computed(() => props.tab().id);
  const isActive = computed(() => props.tab().active);
  const isAvailable = computed(() => props.tab().available);
  const tabTitle = computed(() => props.tab().title);
  const agentKey = computed(() => (props.tab().isAgent ? (props.tab().programKey ?? null) : null));
  const statusBadge = computed(() => resolveTabStatusBadge(props.tab().agentState ?? null));
  const dragPayload = computed<TabDragPayload>(() => ({
    kind: "sigo-tab",
    spaceId: props.spaceId(),
    tabId: tabId(),
  }));

  // Auto-scroll the active tab into view inside the horizontal `<Scroll>` strip.
  effect(() => {
    if (!isActive()) return;
    queueMicrotask(() => {
      capsuleRef()?.reveal({
        horizontal: "nearest",
        animated: !reduceMotion(),
      });
    });
  });

  // Sync draft text and focus when entering inline rename mode.
  effect(() => {
    if (!props.renaming()) return;
    const item = props.tab();
    draftName.set(item.explicitName ?? item.title);
    queueMicrotask(() => {
      const input = inputRef();
      input?.focus();
      input?.selectAll();
    });
  });

  const handleSelectOrDoublePress = () => {
    const id = tabId();
    const now = nowMs();
    if (isActive() && now - lastPressMs() <= DOUBLE_CLICK_WINDOW_MS) {
      lastPressMs.set(0);
      props.onBeginRename(id);
      return;
    }
    lastPressMs.set(now);
    if (!isActive()) {
      props.onSelect(id);
    }
  };

  const commitInlineRename = () => {
    void props.onCommitRename(tabId(), draftName());
  };

  const containerStyle = computed(() => {
    const layout = props.stripLayout();
    return {
      maxWidth: layout.tabMaxWidth,
      ...(layout.tabWidth !== null ? { width: layout.tabWidth } : {}),
      ...(layout.tabMinWidth > 0 ? { minWidth: layout.tabMinWidth } : { minWidth: 0 }),
    };
  });

  const accessibilityLabel = computed(() => {
    const title = tabTitle();
    const badge = statusBadge();
    if (badge === "attention") return `${title}, needs you`;
    if (badge === "active") return `${title}, in progress`;
    return title;
  });

  return (
    <View
      ref={(el) => {
        capsuleRef.set(el);
        props.onRegisterCapsuleRef?.(props.tab().id, el);
      }}
      class={
        paneDropHovered()
          ? "relative h-[32px] shrink-0 rounded-(--radius-capsule) bg-accent-dim border border-accent"
          : dragOverEdge() === "before"
            ? "relative h-[32px] shrink-0 border-l-2 border-accent"
            : dragOverEdge() === "after"
              ? "relative h-[32px] shrink-0 border-r-2 border-accent"
              : "relative h-[32px] shrink-0"
      }
      style={containerStyle()}
      dragValue={props.renaming() ? undefined : dragPayload()}
      canDrop={(value) => {
        if (isTabDragPayload(value)) {
          return value.spaceId === props.spaceId() && value.tabId !== props.tab().id;
        }
        if (isPaneDragPayload(value)) {
          return (
            (value.spaceId === "" || value.spaceId === props.spaceId()) &&
            value.tabId !== props.tab().id
          );
        }
        return false;
      }}
      onDragEnter={(event) => {
        if (isPaneDragPayload(event.value)) {
          beginPaneDragSession(event.value);
          paneDropHovered.set(true);
          activeTabDropHighlight.set({ kind: "tab", tabId: props.tab().id });
        }
      }}
      onDragOver={(event) => {
        if (isPaneDragPayload(event.value)) {
          paneDropHovered.set(true);
          activeTabDropHighlight.set({ kind: "tab", tabId: props.tab().id });
          return;
        }
        if (!isTabDragPayload(event.value)) return;
        dragOverEdge.set(event.x >= event.width / 2 ? "after" : "before");
      }}
      onDragLeave={() => {
        dragOverEdge.set(null);
        if (paneDropHovered()) {
          paneDropHovered.set(false);
          const current = activeTabDropHighlight();
          if (current?.kind === "tab" && current.tabId === props.tab().id) {
            activeTabDropHighlight.set(null);
          }
        }
      }}
      onDrop={(event) => {
        dragOverEdge.set(null);
        paneDropHovered.set(false);
        if (isPaneDragPayload(event.value)) {
          const payload = event.value;
          clearPaneDragSession();
          if (
            (payload.spaceId === "" || payload.spaceId === props.spaceId()) &&
            payload.tabId !== props.tab().id
          ) {
            props.onDropPaneToTab?.(payload, props.tab().id);
          }
          return;
        }
        if (!isTabDragPayload(event.value)) return;
        if (event.value.spaceId !== props.spaceId()) return;
        props.onDropReorder(event.value.tabId, props.tab().id, event.x, event.width);
      }}
      onPressDown={(event) => {
        if (event.clickCount >= 2 && !props.renaming()) {
          props.onBeginRename(props.tab().id);
        }
      }}
      onAuxClick={(event) => {
        if (event.button === "middle") {
          props.onClose(props.tab().id);
        }
      }}
      onContextMenu={(event) => {
        props.onContextMenu(props.tab().id, event.pagePosition);
      }}
    >
      <Tab
        testID={`workbench-tab-${tabId()}`}
        selected={isActive()}
        size="md"
        accessibilityLabel={accessibilityLabel()}
        class={
          isActive()
            ? "w-full h-[32px] pl-2.5 pr-1.5 rounded-(--radius-capsule) gap-2 font-medium text-fg"
            : "w-full h-[32px] px-3 rounded-(--radius-capsule) gap-2 font-medium text-fg-muted hover:text-fg"
        }
        onPress={handleSelectOrDoublePress}
      >
        <View class="relative w-[16px] h-[16px] shrink-0 items-center justify-center">
          <AgentMark
            testID={`workbench-tab-icon-${tabId()}`}
            agent={agentKey()}
            fallback="shell"
            size="md"
          />
          {() => {
            const tone = statusBadge();
            if (!tone) return null;
            return (
              <StatusBadgeDot
                testID={`workbench-tab-badge-${tabId()}`}
                tone={tone}
                knockoutSurface={isActive() ? "float" : "ground"}
                class="absolute right-[-2px] bottom-[-2px]"
              />
            );
          }}
        </View>

        {() =>
          props.renaming() ? (
            <Input
              ref={(el) => {
                inputRef.set(el);
              }}
              testID="workbench-tab-rename-input"
              accessibilityLabel="Rename tab"
              value={draftName()}
              class="flex-1 min-w-[60px] h-[22px] px-1 bg-surface-card border border-line-focus rounded-(--radius-inner) text-(--text-body) font-medium text-fg"
              onChange={(event) => {
                draftName.set(event.value);
              }}
              onSubmit={commitInlineRename}
              onBlur={() => {
                props.onCancelRename();
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  props.onCancelRename();
                }
              }}
            />
          ) : (
            <Text
              testID={`workbench-tab-title-${tabId()}`}
              class={
                isAvailable()
                  ? "flex-1 min-w-0 text-(--text-body) font-medium truncate select-none"
                  : "flex-1 min-w-0 text-(--text-body) font-medium text-fg-subtle truncate select-none"
              }
            >
              {() => tabTitle()}
            </Text>
          )
        }

        {() =>
          isActive() && !props.renaming() ? (
            <View
              testID={`workbench-tab-close-${tabId()}`}
              role="button"
              accessibilityLabel={`Close ${tabTitle()}`}
              class="w-[18px] h-[18px] shrink-0 items-center justify-center rounded-(--radius-capsule) hover:bg-fill-hover cursor-default"
              onPress={() => {
                props.onClose(tabId());
              }}
            >
              <Icon name="x" size="xs" tone="subtle" />
            </View>
          ) : null
        }
      </Tab>
    </View>
  );
}
