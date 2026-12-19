import {
  type Accessor,
  computed,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  Text,
  View,
} from "nsh";
import { type LayoutShellSnapshot, SigoLayout, SigoScratch } from "sigo-native";

import { WORKBENCH_SPRING, workbenchTokens } from "../tokens.ts";

export interface TabBarProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
}

const AGENT_PRESETS = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "openCode", label: "OpenCode" },
  { id: "antigravity", label: "Antigravity" },
] as const;

/**
 * Native Space tab bar + Create menu (`DeskShell.dc.html`, `DeskNewTerminal.dc.html`, `DP-063`).
 * Drives tab active transitions via NSH `AnimatedValue` (respecting `reduceMotion`) so switching
 * tabs never causes QuickJS GC frame stalls (Gate 9).
 */
export function TabBar(props: TabBarProps) {
  const createMenuOpen = signal(false);
  const tokens = computed(() => workbenchTokens(props.layout().theme));
  const activeTabAnim = createAnimatedValue(1);
  let lastTabId = props.layout().activeTabId;

  effect(() => {
    const nextTabId = props.layout().activeTabId;
    if (nextTabId === lastTabId) return;
    lastTabId = nextTabId;
    if (reduceMotion()) {
      activeTabAnim.set(1);
    } else {
      activeTabAnim.set(0.85);
      void activeTabAnim.spring(1, WORKBENCH_SPRING);
    }
  });

  return (
    <View testID="workbench-tabbar-root" class="gap-1">
      <View
        testID="workbench-tabbar"
        class="flex-row items-center justify-between gap-2 px-3 py-2"
        style={{
          backgroundColor: tokens().surfaceCard,
          borderColor: tokens().lineHair,
          borderWidth: 1,
        }}
      >
        <View class="flex-row items-center gap-2">
          {() =>
            props.layout().sidebarCollapsed ? (
              <View
                testID="workbench-sidebar-expand"
                role="button"
                class="px-2 py-1"
                onPress={() => {
                  void SigoLayout.dispatch(JSON.stringify({ type: "toggleSidebar" }));
                }}
              >
                <Text style={{ color: tokens().fgMuted }}>Show sidebar</Text>
              </View>
            ) : null
          }
          <View testID="workbench-tablist" class="flex-row items-center gap-1">
            {() =>
              props.layout().tabs.map((tab) => (
                <View
                  testID={`workbench-tab-${tab.id}`}
                  class="flex-row items-center gap-1 px-2 py-1"
                  style={{
                    backgroundColor: tab.active ? tokens().fillSelected : tokens().fillRegular,
                    borderRadius: tokens().rowRadius,
                    opacity: tab.active ? activeTabAnim : 1,
                  }}
                >
                  <View
                    role="button"
                    onPress={() => {
                      void SigoLayout.dispatch(
                        JSON.stringify({ type: "selectTab", tabId: tab.id }),
                      );
                    }}
                  >
                    <Text style={{ color: tab.available ? tokens().fg : tokens().fgSubtle }}>
                      {tab.name}
                    </Text>
                  </View>
                  <View
                    testID={`workbench-tab-close-${tab.id}`}
                    role="button"
                    class="px-1"
                    onPress={() => {
                      void SigoLayout.dispatch(
                        JSON.stringify({
                          type: "closeTab",
                          tabId: tab.id,
                          disposition: "keep",
                        }),
                      );
                    }}
                  >
                    <Text style={{ color: tokens().fgMuted }}>Close</Text>
                  </View>
                </View>
              ))
            }
          </View>
        </View>

        <View class="flex-row items-center gap-2">
          <View
            testID="workbench-create-menu-button"
            role="button"
            class="px-2 py-1"
            style={{
              backgroundColor: tokens().fillRegular,
              borderRadius: tokens().rowRadius,
            }}
            onPress={() => createMenuOpen.set(!createMenuOpen())}
          >
            <Text style={{ color: tokens().fg }}>Create</Text>
          </View>
        </View>
      </View>

      {() =>
        createMenuOpen() ? (
          <View
            testID="workbench-create-menu"
            class="flex-row flex-wrap items-center gap-2 px-3 py-2"
            style={{
              backgroundColor: tokens().surfacePopover,
              borderColor: tokens().lineHair,
              borderWidth: 1,
              borderRadius: tokens().panelRadius,
            }}
          >
            <View
              testID="workbench-create-terminal"
              role="button"
              class="px-2 py-1"
              onPress={() => {
                createMenuOpen.set(false);
                void SigoLayout.dispatch(JSON.stringify({ type: "createTab" }));
              }}
            >
              <Text style={{ color: tokens().fg }}>Terminal</Text>
            </View>
            {AGENT_PRESETS.map((preset) => (
              <View
                testID={`workbench-create-agent-${preset.id}`}
                role="button"
                class="px-2 py-1"
                onPress={() => {
                  createMenuOpen.set(false);
                  void SigoLayout.dispatch(
                    JSON.stringify({ type: "createAgentTab", preset: preset.id }),
                  );
                }}
              >
                <Text style={{ color: tokens().fg }}>{preset.label}</Text>
              </View>
            ))}
            <View
              testID="workbench-create-space"
              role="button"
              class="px-2 py-1"
              onPress={() => {
                createMenuOpen.set(false);
                void SigoLayout.dispatch(JSON.stringify({ type: "createSpace" }));
              }}
            >
              <Text style={{ color: tokens().fg }}>New space</Text>
            </View>
            <View
              testID="workbench-create-worktree"
              role="button"
              class="px-2 py-1"
              onPress={() => {
                createMenuOpen.set(false);
                void SigoLayout.dispatch(JSON.stringify({ type: "openWorktreePicker" }));
              }}
            >
              <Text style={{ color: tokens().fg }}>Open worktree</Text>
            </View>
            <View
              testID="workbench-create-scratch"
              role="button"
              class="px-2 py-1"
              onPress={() => {
                createMenuOpen.set(false);
                void SigoScratch.toggle();
              }}
            >
              <Text style={{ color: tokens().fg }}>New Scratch Terminal</Text>
            </View>
          </View>
        ) : null
      }
    </View>
  );
}
