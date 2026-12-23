import { type Accessor, computed, View } from "nsh";

import { AttentionDot, IconButton } from "../ui/index.ts";
import type { DeskShellChromeContext } from "./slots.ts";

/** Room at the left of the first title row when the sidebar is hidden (`DeskShell.dc.html`). */
export function resolveLeadInset(sidebarInline: boolean, fullScreen: boolean): number {
  if (sidebarInline) return 0;
  return fullScreen ? 34 : 106;
}

/**
 * The one sidebar button. It sits at the end of the sidebar strip and, with the sidebar hidden,
 * in the first card's title row after the window controls. The red dot stands for Home's when
 * the list is out of sight (decision 0168).
 */
export function DeskSidebarToggle(props: {
  readonly context: DeskShellChromeContext;
  readonly needsYou: Accessor<boolean>;
}) {
  const open = computed(() => props.context.sidebarMode() !== "collapsed");
  const dot = computed(() => !open() && props.needsYou());
  return (
    <View
      class="absolute top-[16px] z-30"
      style={{ left: open() ? 226 : props.context.fullScreen() ? 14 : 86 }}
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
