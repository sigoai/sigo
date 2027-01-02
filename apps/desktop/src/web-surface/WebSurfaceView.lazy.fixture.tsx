import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { WebSurfaceSnapshot } from "sigo-native";

import { WebSurfaceView } from "./WebSurfaceView.tsx";

function hiddenSurface(): WebSurfaceSnapshot {
  return {
    host: { kind: "dormant" },
    presentation: { kind: "workbench" },
    activeTabId: "",
    activeRoute: "/",
    activeTitle: "",
    mountedTabs: 0,
    openTabs: [],
    rightPanel: { kind: "none" },
    findInView: false,
    peekTabId: "",
    peekRoute: "",
    peekTitle: "",
    dialog: false,
    behindRoute: "",
    theme: "dark",
    resolvedTheme: "dark",
    density: "comfortable",
    pageZoomPercent: 100,
    keptMessages: 0,
    reducedMotion: true,
    serviceOrigin: "https://api.sigo.sh",
    accountId: "acct-1",
    lastFocusTarget: "pane",
    blockedBridgeCount: 0,
    blockedNavigationCount: 0,
    storeWipeCount: 0,
    lastWipedAccountId: "",
    lastWipedStoreUuid: "",
  };
}

const webState = signal<WebSurfaceSnapshot>(hiddenSurface());

mount(() => (
  <Window
    id="web-surface-lazy-fixture"
    title="Web Surface Lazy Fixture"
    defaultSize={{ width: 960, height: 640 }}
  >
    {() => (
      <View class="flex-1 gap-2 p-3">
        <View
          testID="fixture-open-web"
          role="button"
          onPress={() => {
            const cur = webState();
            webState.set({
              ...cur,
              presentation: { kind: "page" },
              activeTabId: "tab-workspaces",
              activeRoute: "/sigo-team/tasks",
              activeTitle: "Workspaces",
              openTabs: [
                {
                  tabId: "tab-workspaces",
                  route: "/sigo-team/tasks",
                  title: "Workspaces",
                  active: true,
                  rightPanel: { kind: "none" },
                },
              ],
              mountedTabs: 1,
            });
          }}
        >
          <Text>Open Web</Text>
        </View>
        <View
          testID="fixture-hide-web"
          role="button"
          onPress={() => {
            const cur = webState();
            webState.set({
              ...cur,
              presentation: { kind: "workbench" },
            });
          }}
        >
          <Text>Hide Web</Text>
        </View>
        <View
          testID="fixture-mark-ready"
          role="button"
          onPress={() => {
            const cur = webState();
            webState.set({ ...cur, host: { kind: "ready" } });
          }}
        >
          <Text>Mark ready</Text>
        </View>
        <WebSurfaceView webSurface={webState} />
      </View>
    )}
  </Window>
));
