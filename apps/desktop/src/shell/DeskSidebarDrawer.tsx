import { computed, effect, LayoutAnimation, reduceMotion, Text, View } from "nsh";

import { Icon, IconButton } from "../ui/index.ts";
import { SIDEBAR_OPEN_WIDTH } from "./narrow-window.ts";
import type { DeskShellChromeContext, DeskShellSidebarSlots } from "./slots.ts";

export interface DeskSidebarDrawerProps {
  readonly context: DeskShellChromeContext;
  readonly slots?: DeskShellSidebarSlots;
  readonly onDismissOverlay?: () => void;
}

const SIDEBAR_ANIMATION = {
  duration: 220,
  update: {
    type: "easeInEaseOut" as const,
  },
};

/**
 * 264px flat full-height drawer sidebar (`DeskShell.dc.html`, Decision 0058, `DU-002`, SIGO-1104).
 *
 * - Flat solid `bg-surface-ground`: no outer radius, no shadow, no vibrancy, no divider border.
 * - Outer wrapper animates width (`264 -> 0`) via `LayoutAnimation` (instant under Reduce Motion);
 *   state transitions never depend on `LayoutAnimation`'s timer `onEnd`.
 * - Inner track stays fixed at `264px` right-anchored inside `overflow-hidden` so labels never
 *   reflow or wrap during collapse/expand.
 * - Child section slots stay mounted when collapsed so keyboard shortcuts and live streams
 *   never unmount or rebuild the component tree.
 */
export function DeskSidebarDrawer(props: DeskSidebarDrawerProps) {
  const isInline = computed(() => props.context.sidebarMode() === "inline");
  const isOverlay = computed(() => props.context.sidebarMode() === "overlay");
  const isCollapsed = computed(() => props.context.sidebarMode() === "collapsed");

  let lastInline = isInline();
  effect(() => {
    const nextInline = isInline();
    if (nextInline === lastInline) return;
    lastInline = nextInline;
    if (!reduceMotion()) {
      LayoutAnimation.configureNext(SIDEBAR_ANIMATION);
    }
  });

  const renderSidebarBody = () => (
    <View
      testID="workbench-sidebar"
      role="navigation"
      accessibilityLabel="Workbench navigation"
      class="h-full flex-col bg-surface-ground select-none"
      style={{
        position: "absolute",
        right: 0,
        top: 0,
        bottom: 0,
        width: SIDEBAR_OPEN_WIDTH,
      }}
    >
      <View testID="desk-sidebar-search-slot" class="px-3 pb-2 shrink-0">
        {props.slots?.search ? (
          props.slots.search(props.context)
        ) : (
          <View
            testID="workbench-sidebar-search"
            role="button"
            accessible={true}
            focusable={true}
            accessibilityLabel="Jump to terminal or Space"
            class="h-[32px] px-2.5 flex-row items-center justify-between bg-fill-regular hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
            onPress={props.context.onOpenSearch}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                props.context.onOpenSearch();
              }
            }}
          >
            <View class="flex-row items-center gap-2">
              <Icon name="search" size="xs" tone="subtle" />
              <Text class="text-(--text-body-sm) text-fg-muted select-none">Search</Text>
            </View>
            <Text class="text-(--text-label) text-fg-subtle select-none">⌘K</Text>
          </View>
        )}
      </View>

      <View
        testID="desk-sidebar-scroll"
        class="flex-1 min-h-0 flex-col gap-3 px-2 pb-2 overflow-hidden"
      >
        {props.slots?.bots ? (
          <View testID="desk-sidebar-bots-slot" class="shrink-0">
            {props.slots.bots(props.context)}
          </View>
        ) : null}
        {props.slots?.spaces ? (
          <View
            testID="desk-sidebar-spaces-slot"
            class="shrink-0 flex-col overflow-hidden"
            style={{ maxHeight: "45%" }}
          >
            {props.slots.spaces(props.context)}
          </View>
        ) : null}
        {props.slots?.inbox ? (
          <View testID="desk-sidebar-inbox-slot" class="flex-1 min-h-0 flex-col overflow-hidden">
            {props.slots.inbox(props.context)}
          </View>
        ) : null}
        {props.slots?.explainers ? (
          <View testID="desk-sidebar-explainers-slot" class="shrink-0">
            {props.slots.explainers(props.context)}
          </View>
        ) : null}
      </View>

      <View
        testID="desk-sidebar-footer-slot"
        class="h-[52px] px-3 flex-row items-center justify-between shrink-0"
      >
        {props.slots?.footer ? (
          props.slots.footer(props.context)
        ) : (
          <View class="flex-1 flex-row items-center justify-end gap-1">
            <IconButton
              testID="desk-sidebar-settings-button"
              icon="settings"
              size="md"
              variant="ghost"
              accessibilityLabel="Settings"
              onPress={props.context.onOpenSettings}
            />
          </View>
        )}
      </View>
    </View>
  );

  return (
    <View
      testID="workbench-sidebar-container"
      class={
        isOverlay() ? "absolute inset-0 z-30 flex-row" : "relative h-full shrink-0 overflow-hidden"
      }
      style={
        isOverlay()
          ? { pointerEvents: "auto" }
          : {
              width: isInline() ? SIDEBAR_OPEN_WIDTH : 0,
              pointerEvents: isCollapsed() ? "none" : "auto",
            }
      }
      onKeyDown={(event) => {
        if (isOverlay() && event.key === "Escape") {
          props.onDismissOverlay?.();
        }
      }}
    >
      {isOverlay() ? (
        <View
          testID="desk-sidebar-overlay-drawer"
          class="relative h-full overflow-hidden bg-surface-ground"
          style={{ width: SIDEBAR_OPEN_WIDTH }}
        >
          {renderSidebarBody()}
        </View>
      ) : (
        renderSidebarBody()
      )}
      {() =>
        isOverlay() ? (
          <View
            testID="desk-sidebar-overlay-scrim"
            role="button"
            accessibilityLabel="Close navigation sidebar"
            class="flex-1 bg-fill-scrim"
            onPress={() => props.onDismissOverlay?.()}
          />
        ) : null
      }
    </View>
  );
}
