import { computed, Text, View } from "nsh";

import { IconButton, TitleBar } from "../ui/index.ts";
import { SIDEBAR_OPEN_WIDTH } from "./narrow-window.ts";
import type { DeskShellChromeContext, DeskShellTitleBarSlots } from "./slots.ts";

/** Left padding in native macOS full-screen mode so the sidebar toggle aligns with Search (`x=18`). */
const FULLSCREEN_LEADING_INSET = 12;

export interface DeskTitleBarProps {
  readonly context: DeskShellChromeContext;
  readonly slots?: DeskShellTitleBarSlots;
  readonly showRightRailToggle?: boolean;
}

function spaceInitial(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "S";
  return (trimmed[0] ?? "S").toUpperCase();
}

/**
 * Persistent 44px fused desktop title bar (`DeskShell.dc.html`, `DP-050`, `DU-001`, SIGO-1104).
 *
 * - Each TitleBar lets NSH reserve space where it overlaps the native window controls.
 * - Full-screen mode drops traffic-light clearance so the sidebar toggle aligns cleanly with
 *   Search (`x=18`) without swallowing clicks or touching `closable` (`longbridge/nsh#6743`).
 * - Blank regions inherit native window dragging, including the pane drop area after the tabs.
 *   NSH keeps presses on the tab and Create controls in the app.
 * - When the sidebar is collapsed, exposes the leading Space letter tile + name slot before tabs.
 */
export function DeskTitleBar(props: DeskTitleBarProps) {
  const sidebarInline = computed(() => props.context.sidebarMode() === "inline");
  const showWorkbenchControls = computed(
    () =>
      props.context.activeStageMode() !== "webSurface" &&
      props.context.activeStageMode() !== "recovery",
  );
  const sidebarToggleLabel = computed(() => (sidebarInline() ? "Hide sidebar" : "Show sidebar"));

  return (
    <View
      testID="desk-titlebar"
      accessibilityLabel="Window title bar"
      class="absolute top-0 left-0 right-0 z-40 h-[44px] flex-row"
      style={{ pointerEvents: showWorkbenchControls() ? "auto" : "box-none" }}
      desktop={{ windowDrag: showWorkbenchControls() }}
    >
      <View
        testID="desk-titlebar-leading-rail"
        class="h-full shrink-0"
        style={sidebarInline() ? { width: SIDEBAR_OPEN_WIDTH } : {}}
        desktop={{ windowDrag: true }}
      >
        <TitleBar>
          <View
            class="flex-row items-center gap-1.5"
            desktop={{ windowDrag: false }}
            style={{ marginLeft: props.context.fullScreen() ? FULLSCREEN_LEADING_INSET : 0 }}
          >
            <IconButton
              testID="workbench-sidebar-toggle"
              icon="panel-left"
              size="md"
              variant="ghost"
              accessibilityLabel={sidebarToggleLabel()}
              onPress={props.context.onToggleSidebar}
            />
            {() =>
              !sidebarInline() && showWorkbenchControls() ? (
                props.slots?.leading ? (
                  props.slots.leading(props.context)
                ) : (
                  <View
                    testID="desk-titlebar-collapsed-space"
                    class="flex-row items-center gap-1.5 px-1.5"
                  >
                    <View
                      testID="desk-titlebar-space-tile"
                      class="w-[20px] h-[20px] items-center justify-center bg-fill-regular rounded-(--radius-inner)"
                    >
                      <Text class="text-(--text-label) font-semibold text-fg-muted select-none">
                        {() => spaceInitial(props.context.activeSpaceName())}
                      </Text>
                    </View>
                    <Text
                      testID="desk-titlebar-space-name"
                      class="text-(--text-body-sm) font-medium text-fg select-none truncate"
                    >
                      {() => props.context.activeSpaceName() || "Space"}
                    </Text>
                  </View>
                )
              ) : null
            }
          </View>
        </TitleBar>
      </View>

      <View
        class="flex-1 min-w-0"
        style={{
          visibility: showWorkbenchControls() ? "visible" : "hidden",
          pointerEvents: showWorkbenchControls() ? "auto" : "none",
        }}
      >
        <TitleBar>
          <View
            testID="desk-titlebar-main"
            class="flex-1 h-full flex-row items-center justify-between gap-2 pl-1.5 pr-2"
            desktop={{ windowDrag: true }}
          >
            <View
              testID="desk-titlebar-tabs-slot"
              class="flex-1 h-full flex-row items-center overflow-hidden"
            >
              {props.slots?.tabs ? props.slots.tabs(props.context) : null}
            </View>

            <View
              testID="desk-titlebar-trailing-slot"
              class="flex-row items-center gap-1 shrink-0"
              desktop={{ windowDrag: false }}
            >
              {props.slots?.trailing ? props.slots.trailing(props.context) : null}
              {props.showRightRailToggle !== false ? (
                <IconButton
                  testID="desk-titlebar-files-toggle"
                  icon="panel-right"
                  size="md"
                  variant="ghost"
                  selected={props.context.rightRailMode() !== "closed"}
                  accessibilityLabel="Toggle Files sidebar"
                  onPress={props.context.onToggleRightRail}
                />
              ) : null}
            </View>
          </View>
        </TitleBar>
      </View>
    </View>
  );
}
