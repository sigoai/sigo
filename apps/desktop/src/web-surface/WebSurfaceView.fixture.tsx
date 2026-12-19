import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { WebSurfaceSnapshot } from "sigo-native";

import { ExplainerPeek } from "./ExplainerPeek.tsx";
import { WebSurfaceView } from "./WebSurfaceView.tsx";

function initialWebSurface(): WebSurfaceSnapshot {
  return {
    mounted: true,
    ready: false,
    visible: true,
    activeTabId: "tab-projects",
    activeRoute: "/?workspaces=ws-1&tab=projects",
    activeTitle: "Projects",
    mountedTabs: 2,
    openTabs: [
      {
        tabId: "tab-projects",
        route: "/?workspaces=ws-1&tab=projects",
        title: "Projects",
        active: true,
      },
      {
        tabId: "tab-docs",
        route: "/?workspaces=ws-1&tab=documents",
        title: "Documents",
        active: false,
      },
    ],
    peekOpen: false,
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
  <Window id="web-surface-fixture" title="Web Surface Fixture">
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
                visible: false,
                peekOpen: true,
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
        <ExplainerPeek
          webSurface={webState}
          onPin={() => {
            lastAction.set("pin-peek");
            const cur = webState();
            webState.set({
              ...cur,
              peekOpen: false,
              visible: true,
              activeTabId: "explainer-tab-1",
              activeTitle: cur.peekTitle,
              revision: cur.revision + 1,
            });
          }}
          onClose={() => {
            lastAction.set("close-peek");
            const cur = webState();
            webState.set({ ...cur, peekOpen: false, revision: cur.revision + 1 });
          }}
        />
        <WebSurfaceView
          webSurface={webState}
          onSelectTab={(tabId) => {
            lastAction.set(`select:${tabId}`);
          }}
          onCloseTab={(tabId) => {
            lastAction.set(`close:${tabId}`);
          }}
          onHide={() => {
            lastAction.set("hide");
          }}
        />
      </View>
    )}
  </Window>
));
