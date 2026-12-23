import { computed, effect, type JSX, LayoutAnimation, reduceMotion, View } from "nsh";

import { IconButton, Tooltip } from "../ui/index.ts";
import { SIDEBAR_OPEN_WIDTH } from "./narrow-window.ts";
import type { DeskShellChromeContext } from "./slots.ts";

export interface DeskSidebarDrawerProps {
  readonly context: DeskShellChromeContext;
  readonly children?: (ctx: DeskShellChromeContext) => JSX.Element;
  readonly onDismissOverlay?: () => void;
}

const SIDEBAR_ANIMATION = {
  duration: 220,
  update: {
    type: "easeInEaseOut" as const,
  },
};

/**
 * 264px flat full-height drawer sidebar (`DeskShell.dc.html`, decisions 0058 and 0168, `DU-002`).
 *
 * - Flat solid `bg-surface-ground`: no outer radius, no shadow, no vibrancy, no divider border.
 * - The top strip holds the window controls, Search and the sidebar button (drawn by the shell so
 *   it stays when the sidebar is hidden); its empty part moves the window.
 * - Outer wrapper animates width (`264 -> 0`) via `LayoutAnimation` (instant under Reduce Motion);
 *   state transitions never depend on `LayoutAnimation`'s timer `onEnd`.
 * - Inner track stays fixed at `264px` right-anchored inside `overflow-hidden` so labels never
 *   reflow or wrap during collapse/expand, and stays mounted when collapsed.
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
      <View
        testID="workbench-sidebar"
        role="navigation"
        accessibilityLabel="Workbench navigation"
        class="absolute inset-y-0 h-full flex-col bg-surface-ground select-none px-2.5 pb-2.5"
        style={{ width: SIDEBAR_OPEN_WIDTH, ...(isOverlay() ? { left: 0 } : { right: 0 }) }}
      >
        <View
          testID="desk-sidebar-strip"
          class="h-[60px] shrink-0 flex-row items-center justify-end pr-8"
          desktop={{ windowDrag: true }}
        >
          <View desktop={{ windowDrag: false }}>
            <IconButton
              testID="workbench-sidebar-search"
              icon="search"
              iconSize="md"
              tone="subtle"
              accessibilityLabel="Search"
              tooltip={<Tooltip>Search ⌘K</Tooltip>}
              onPress={props.context.onOpenSearch}
            />
          </View>
        </View>
        {props.children?.(props.context)}
      </View>
      {() =>
        isOverlay() ? (
          <View
            testID="desk-sidebar-overlay-scrim"
            role="button"
            accessibilityLabel="Close navigation sidebar"
            class="flex-1 bg-fill-scrim"
            style={{ marginLeft: SIDEBAR_OPEN_WIDTH }}
            onPress={() => props.onDismissOverlay?.()}
          />
        ) : null
      }
    </View>
  );
}
