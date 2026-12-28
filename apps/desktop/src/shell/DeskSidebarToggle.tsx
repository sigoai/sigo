import { computed, View } from "nsh";

import { IconButton } from "../ui/index.ts";
import type { DeskShellChromeContext } from "./slots.ts";

/** Left edge of the button: at the end of the list, and past the window controls without it. */
const LEFT = { inline: 266, overlay: 266, collapsed: 86 } as const;

/** Room for the button at the left of the title row of a page while the list is hidden. */
export function resolveLeadInset(sidebarInline: boolean): number {
  return sidebarInline ? 0 : 42;
}

/** The same for the tabs. */
export function resolveTabInset(sidebarInline: boolean): number {
  return sidebarInline ? 0 : 50;
}

/**
 * The button that hides the list beside the navigation, level with the tabs. What waits is a number
 * in the navigation, which is always in view (decision 0227).
 */
export function DeskSidebarToggle(props: { readonly context: DeskShellChromeContext }) {
  const open = computed(() => props.context.sidebarMode() !== "collapsed");
  return (
    <View
      class="absolute top-[16px] z-30"
      style={{ left: LEFT[props.context.sidebarMode()] }}
      desktop={{ windowDrag: false }}
    >
      <IconButton
        testID="workbench-sidebar-toggle"
        icon="panel-left"
        iconSize="md"
        tone="subtle"
        accessibilityLabel={open() ? "Hide sidebar" : "Show sidebar"}
        onPress={props.context.onToggleSidebar}
      />
    </View>
  );
}
