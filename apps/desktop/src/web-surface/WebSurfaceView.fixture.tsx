import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { WebSurfaceSnapshot } from "sigo-native";

import { ExplainerPeek } from "./ExplainerPeek.tsx";
import { WebSurfaceView } from "./WebSurfaceView.tsx";

function initialWebSurface(): WebSurfaceSnapshot {
  return {
    mounted: true,
    ready: false,
    presentation: { kind: "page" },
    activeTabId: "tab-workspaces",
    activeRoute: "/?workspaces=ws-1",
    activeTitle: "Workspaces",
    mountedTabs: 2,
    openTabs: [
      {
        tabId: "tab-workspaces",
        route: "/?workspaces=ws-1",
        title: "Workspaces",
        active: true,
      },
      {
        tabId: "tab-docs",
        route: "/?workspaces=ws-1&tab=documents",
        title: "Documents",
        active: false,
      },
    ],
    peekTabId: "",
    peekRoute: "",
    peekTitle: "",
    theme: "dark",
    resolvedTheme: "dark",
    density: "comfortable",
    reducedMotion: true,
    devOrigin: "",
    serviceOrigin: "https://api.sigo.sh",
    accountId: "acct-1",
    lastFocusTarget: "webview",
    blockedBridgeCount: 0,
    blockedNavigationCount: 0,
    storeWipeCount: 0,
    lastWipedAccountId: "",
    lastWipedStoreUuid: "",
    revision: 1,
  };
}

const webState = signal<WebSurfaceSnapshot>(initialWebSurface());
const lastAction = signal("none");

mount(() => (
  <Window
    id="web-surface-fixture"
    title="Web Surface Fixture"
    defaultSize={{ width: 960, height: 640 }}
  >
    {() => (
      <View class="flex-1 gap-2 p-3">
        <Text testID="fixture-action">{() => `Action: ${lastAction()}`}</Text>
        <View class="flex-row gap-2">
          <View
            testID="fixture-mark-ready"
            role="button"
            onPress={() => {
              const cur = webState();
              webState.set({ ...cur, ready: true, revision: cur.revision + 1 });
            }}
          >
            <Text>Mark ready</Text>
          </View>
          <View
            testID="fixture-open-peek"
            role="button"
            onPress={() => {
              const cur = webState();
              webState.set({
                ...cur,
                presentation: { kind: "peek" },
                peekTabId: "explainer-peek",
                peekRoute: "/?explainers=exp-1",
                peekTitle: "Architecture Walkthrough",
                revision: cur.revision + 1,
              });
            }}
          >
            <Text>Open peek</Text>
          </View>
        </View>
        <WebSurfaceView webSurface={webState} />
        <ExplainerPeek
          webSurface={webState}
          sidebarCollapsed={() => true}
          onPin={() => {
            lastAction.set("pin-peek");
            const cur = webState();
            webState.set({
              ...cur,
              presentation: { kind: "page" },
              activeTabId: "explainer-tab-1",
              activeTitle: cur.peekTitle,
              revision: cur.revision + 1,
            });
          }}
          onClose={() => {
            lastAction.set("close-peek");
            const cur = webState();
            webState.set({
              ...cur,
              presentation: { kind: "workbench" },
              revision: cur.revision + 1,
            });
          }}
        />
      </View>
    )}
  </Window>
));
