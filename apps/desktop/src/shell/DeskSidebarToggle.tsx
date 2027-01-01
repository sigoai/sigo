import { type Accessor, computed, View } from "nsh";

import { AttentionDot, IconButton } from "../ui/index.ts";
import type { DeskShellChromeContext } from "./slots.ts";

const BUTTON_SIZE = 28;

/** Room at the left of the title row of a page when the sidebar is hidden (`DeskShell.dc.html`). */
export function resolveLeadInset(sidebarInline: boolean, fullScreen: boolean): number {
  if (sidebarInline) return 0;
  return fullScreen ? 34 : 106;
}

/** The same for the tabs, which start a little further in than the text of a title row. */
export function resolveTabInset(sidebarInline: boolean, fullScreen: boolean): number {
  return sidebarInline ? 0 : resolveLeadInset(false, fullScreen) + 16;
}

/**
 * The one sidebar button. It sits at the end of the sidebar strip and, with the sidebar hidden,
 * after the window controls, level with the tabs. The red dot says that something needs you while
 * the list is out of sight (decision 0179).
 */
export function DeskSidebarToggle(props: {
  readonly context: DeskShellChromeContext;
  readonly needsYou: Accessor<boolean>;
}) {
  const open = computed(() => props.context.sidebarMode() !== "collapsed");
  const dot = computed(() => !open() && props.needsYou());
  const left = () => {
    const mode = props.context.sidebarMode();
    // Over the page the sidebar is a card 8px in, and the button moves with it.
    if (mode === "overlay") return 232;
    if (mode === "inline") return 226;
    return props.context.fullScreen() ? 14 : 86;
  };
  return (
    <View
      class="absolute z-30"
      style={{ top: props.context.barLine() - BUTTON_SIZE / 2, left: left() }}
      desktop={{ windowDrag: false }}
    >
      <IconButton
        testID="workbench-sidebar-toggle"
        icon="panel-left"
        iconSize="md"
        tone="subtle"
        accessibilityLabel={
          open() ? "Hide sidebar" : dot() ? "Show sidebar, something needs you" : "Show sidebar"
        }
        onPress={props.context.onToggleSidebar}
      />
      {() =>
        dot() ? (
          <AttentionDot
            testID="workbench-sidebar-toggle-needs-you"
            class="absolute top-0.5 right-0.5"
          />
        ) : null
      }
    </View>
  );
}
