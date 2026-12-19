import {
  type Accessor,
  computed,
  createAnimatedValue,
  effect,
  reduceMotion,
  Text,
  View,
} from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { WORKBENCH_SPRING, workbenchTokens } from "../tokens.ts";

export interface SidebarProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
}

const SIDEBAR_OPEN_WIDTH = 228;

/**
 * Native Spaces sidebar matching `DeskShell.dc.html` (including macOS full-screen alignment of
 * the sidebar toggle button with Search, `DP-050`, and `AnimatedValue` collapse transitions).
 */
export function Sidebar(props: SidebarProps) {
  const tokens = computed(() => workbenchTokens(props.layout().theme));
  const opacityAnim = createAnimatedValue(props.layout().sidebarCollapsed ? 0 : 1);
  let lastCollapsed = props.layout().sidebarCollapsed;

  effect(() => {
    const collapsed = props.layout().sidebarCollapsed;
    if (collapsed === lastCollapsed) return;
    lastCollapsed = collapsed;
    const target = collapsed ? 0 : 1;
    if (reduceMotion()) {
      opacityAnim.set(target);
    } else {
      void opacityAnim.spring(target, WORKBENCH_SPRING);
    }
  });

  return (
    <View
      testID="workbench-sidebar-container"
      style={{
        width: props.layout().sidebarCollapsed ? 0 : SIDEBAR_OPEN_WIDTH,
        opacity: opacityAnim,
        backgroundColor: tokens().surfaceGround,
        borderColor: tokens().lineHair,
        borderWidth: 1,
      }}
    >
      {() => {
        const snap = props.layout();
        if (snap.sidebarCollapsed) return null;
        return (
          <View testID="workbench-sidebar" class="flex-1 gap-2 p-3">
            <View
              testID="workbench-sidebar-toolbar"
              class="flex-row items-center justify-between"
              style={{ paddingLeft: snap.fullScreen ? snap.searchIconX : snap.sidebarToggleX }}
            >
              <View
                testID="workbench-sidebar-toggle"
                role="button"
                class="px-2 py-1"
                onPress={() => {
                  void SigoLayout.dispatch(JSON.stringify({ type: "toggleSidebar" }));
                }}
              >
                <Text style={{ color: tokens().fgMuted }}>Hide sidebar</Text>
              </View>
            </View>

            <View
              testID="workbench-sidebar-search"
              class="flex-row items-center justify-between px-2 py-1"
              style={{
                paddingLeft: snap.searchIconX,
                backgroundColor: tokens().fillRegular,
                borderRadius: tokens().rowRadius,
              }}
            >
              <Text style={{ color: tokens().fgMuted }}>Search</Text>
              <Text style={{ color: tokens().fgSubtle }}>Cmd+K</Text>
            </View>

            <View class="flex-row items-center justify-between pt-2">
              <Text class="font-medium" style={{ color: tokens().fgMuted }}>
                Spaces
              </Text>
              <View
                testID="workbench-new-space"
                role="button"
                class="px-2 py-0.5"
                onPress={() => {
                  void SigoLayout.dispatch(JSON.stringify({ type: "createSpace" }));
                }}
              >
                <Text style={{ color: tokens().fg }}>New space</Text>
              </View>
            </View>

            <View testID="workbench-spaces-list" class="flex-1 gap-1">
              {snap.spaces.map((space) => (
                <View
                  testID={`workbench-space-${space.id}`}
                  role="button"
                  class="flex-row items-center justify-between px-2 py-1"
                  style={{
                    backgroundColor: space.active ? tokens().fillSelected : "transparent",
                    borderRadius: tokens().rowRadius,
                  }}
                  onPress={() => {
                    void SigoLayout.dispatch(
                      JSON.stringify({ type: "selectSpace", spaceId: space.id }),
                    );
                  }}
                >
                  <Text style={{ color: tokens().fg }}>{space.name}</Text>
                  <Text style={{ color: tokens().fgSubtle }}>{`${space.tabCount}`}</Text>
                </View>
              ))}
            </View>
          </View>
        );
      }}
    </View>
  );
}
