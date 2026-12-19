import { computed, Text, View } from "nsh";

import { IconButton, TitleBar } from "../ui/index.ts";
import { SIDEBAR_OPEN_WIDTH } from "./narrow-window.ts";
import type { DeskShellChromeContext, DeskShellTitleBarSlots } from "./slots.ts";

/** Traffic-light clearance in windowed macOS mode (`controlsOffset: { x: 18, y: 15 }`). */
export const TRAFFIC_LIGHT_LEADING_INSET = 78;
/** Left padding in native macOS full-screen mode so the sidebar toggle aligns with Search (`x=18`). */
export const FULLSCREEN_LEADING_INSET = 12;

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
 * - Windowed mode reserves `78px` for macOS traffic lights (`x=18, y=15`).
 * - Full-screen mode drops traffic-light clearance so the sidebar toggle aligns cleanly with
 *   Search (`x=18`) without swallowing clicks or touching `closable` (`longbridge/nsh#6743`).
 * - Blank regions opt into native `windowDrag` (double-click follows macOS system setting);
 *   interactive controls explicitly opt out (`windowDrag: false`).
 * - When the sidebar is collapsed, exposes the leading Space letter tile + name slot before tabs.
 */
export function DeskTitleBar(props: DeskTitleBarProps) {
  const sidebarInline = computed(() => props.context.sidebarMode() === "inline");
  const leadingInset = computed(() =>
    props.context.fullScreen() ? FULLSCREEN_LEADING_INSET : TRAFFIC_LIGHT_LEADING_INSET,
  );
  const sidebarToggleLabel = computed(() => (sidebarInline() ? "Hide sidebar" : "Show sidebar"));

  return (
    <TitleBar testID="desk-titlebar" accessibilityLabel="Window title bar" class="w-full shrink-0">
      <View
        testID="desk-titlebar-leading-rail"
        class="h-full flex-row items-center justify-between shrink-0"
        desktop={{ windowDrag: true }}
        style={{
          ...(sidebarInline() ? { width: SIDEBAR_OPEN_WIDTH } : {}),
          paddingLeft: leadingInset(),
          paddingRight: sidebarInline() ? 10 : 6,
        }}
      >
        <View class="flex-row items-center gap-1.5" desktop={{ windowDrag: false }}>
          <IconButton
            testID="workbench-sidebar-toggle"
            icon="panel-left"
            size="md"
            variant="ghost"
            accessibilityLabel={sidebarToggleLabel()}
            onPress={props.context.onToggleSidebar}
          />
          {() =>
            !sidebarInline() ? (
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

        {() =>
          sidebarInline() ? (
            <View desktop={{ windowDrag: false }}>
              <IconButton
                testID="desk-titlebar-new-terminal"
                icon="plus"
                size="md"
                variant="ghost"
                accessibilityLabel="New terminal"
                onPress={props.context.onNewTerminal}
              />
            </View>
          ) : null
        }
      </View>

      <View
        testID="desk-titlebar-main"
        class="flex-1 h-full flex-row items-center justify-between gap-2 pr-2"
        desktop={{ windowDrag: true }}
      >
        <View
          testID="desk-titlebar-tabs-slot"
          class="flex-1 h-full flex-row items-center overflow-hidden"
          desktop={{ windowDrag: false }}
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
  );
}
