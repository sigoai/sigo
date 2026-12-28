import {
  cleanup,
  computed,
  effect,
  type JSX,
  keymap,
  LayoutAnimation,
  reduceMotion,
  signal,
  View,
} from "nsh";

import { IconButton, Tooltip } from "../ui/index.ts";
import { LIST_WIDTH, NAV_WIDTH } from "./narrow-window.ts";
import { PageVeil } from "./PageVeil.tsx";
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
 * 232px flat full-height list beside the navigation (`DeskShell.dc.html`, decisions 0058, 0168 and
 * 0227, `DU-002`).
 *
 * - Flat solid `bg-surface-ground`: no outer radius, no shadow, no vibrancy, no divider border.
 * - The top strip holds Search and the sidebar button (drawn by the shell so
 *   it stays when the sidebar is hidden); its empty part moves the window.
 * - Outer wrapper animates width (`232 -> 0`) via `LayoutAnimation` (instant under Reduce Motion);
 *   state transitions never depend on `LayoutAnimation`'s timer `onEnd`.
 * - Inner track stays fixed at `232px` right-anchored inside `overflow-hidden` so labels never
 *   reflow or wrap during collapse/expand, and stays mounted when collapsed.
 * - In a narrow window it is a card over the page, which is veiled (rule M15).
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

  // The terminal under the list can still have the keyboard, and counts as a text input. A name that
  // is edited in the list keeps the key, which ends the edit.
  const focusInList = signal(false);
  effect(() => {
    if (!isOverlay()) return;
    const unbind = keymap.bind("escape", () => props.onDismissOverlay?.(), {
      when: focusInList() ? "notEditing" : "always",
      repeat: false,
      overFocused: true,
    });
    cleanup(() => unbind());
  });

  return (
    <View
      testID="workbench-sidebar-container"
      class={
        isOverlay()
          ? "absolute inset-y-0 right-0 z-30 flex-row"
          : "relative h-full shrink-0 overflow-hidden"
      }
      style={
        isOverlay()
          ? { left: NAV_WIDTH, pointerEvents: "auto" }
          : {
              width: isInline() ? LIST_WIDTH : 0,
              pointerEvents: isCollapsed() ? "none" : "auto",
            }
      }
    >
      <View
        testID="workbench-sidebar"
        role="region"
        onFocusIn={() => focusInList.set(true)}
        onFocusOut={() => focusInList.set(false)}
        accessibilityLabel="Sidebar"
        class={`absolute flex-col bg-surface-ground select-none px-2.5 ${
          isOverlay()
            ? "inset-y-2 left-0 z-10 pb-2 rounded-(--radius-card) corner-squircle border border-line-overlay shadow-xl"
            : "inset-y-0 right-0 pb-2.5"
        }`}
        style={{ width: LIST_WIDTH }}
      >
        <View
          testID="desk-sidebar-strip"
          class={`shrink-0 flex-row items-center justify-end pr-8 ${isOverlay() ? "h-[44px]" : "h-[52px] pt-2"}`}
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
          <PageVeil
            testID="desk-sidebar-overlay-veil"
            label="Hide sidebar"
            class="inset-y-2 left-0 right-2"
            onPress={() => props.onDismissOverlay?.()}
          />
        ) : null
      }
    </View>
  );
}
