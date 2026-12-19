import { type Accessor, computed, nativeComponent, Text, View } from "nsh";
import { SigoWebSurface, type WebSurfaceSnapshot } from "sigo-native";

import { workbenchTokens } from "../workbench/tokens.ts";

const NativeWebView = nativeComponent<{
  readonly devOrigin?: string;
  readonly serviceOrigin?: string;
  readonly accountId?: string;
  readonly initialRoute?: string;
  readonly visible?: boolean;
  readonly inspectable?: boolean;
}>("sigo.webview", {
  props: ["devOrigin", "serviceOrigin", "accountId", "initialRoute", "visible", "inspectable"],
});

export interface WebSurfaceViewProps {
  readonly webSurface: Accessor<WebSurfaceSnapshot>;
  readonly theme?: string | Accessor<string>;
  readonly onSelectTab?: (tabId: string) => void;
  readonly onCloseTab?: (tabId: string) => void;
  readonly onHide?: () => void;
}

/**
 * Long-lived pre-warmed `sigo.webview` host for embedded Web surfaces (ADR-0087 §5, SIGO-1059).
 *
 * Mounted once per window and hidden (never unmounted) when a native Terminal or Chat workbench
 * tab is active so the SPA tab pool, scroll positions, TipTap selection, and unsaved drafts
 * survive Web <-> Terminal and Web <-> Web switches with sub-20 ms flip latency.
 */
export function WebSurfaceView(props: WebSurfaceViewProps) {
  const tokens = computed(() => {
    const resolvedTheme = typeof props.theme === "function" ? props.theme() : props.theme;
    return workbenchTokens(resolvedTheme ?? props.webSurface().resolvedTheme);
  });
  const isShown = computed(() => props.webSurface().visible || props.webSurface().peekOpen);
  const isFullTab = computed(() => props.webSurface().visible && !props.webSurface().peekOpen);
  const showSkeleton = computed(() => isShown() && !props.webSurface().ready);
  const compact = computed(() => props.webSurface().density === "compact");

  return (
    <View
      testID="web-surface-host"
      class={isFullTab() ? "flex-1 gap-1" : ""}
      style={
        isFullTab()
          ? { backgroundColor: tokens().surfaceGround }
          : isShown()
            ? { minHeight: 360 }
            : { height: 0 }
      }
    >
      {() =>
        isFullTab() ? (
          <View
            testID="web-surface-tabbar"
            class={
              compact()
                ? "flex-row items-center justify-between gap-1 px-2 py-1"
                : "flex-row items-center justify-between gap-2 px-3 py-2"
            }
            style={{
              backgroundColor: tokens().surfaceCard,
              borderColor: tokens().lineHair,
              borderWidth: 1,
            }}
          >
            <View testID="web-surface-tablist" class="flex-row items-center gap-1">
              {props.webSurface().openTabs.map((tab) => (
                <View
                  testID={`web-tab-${tab.tabId}`}
                  class={
                    compact()
                      ? "flex-row items-center gap-1 px-2 py-0.5"
                      : "flex-row items-center gap-1 px-2 py-1"
                  }
                  style={{
                    backgroundColor: tab.active ? tokens().fillSelected : tokens().fillRegular,
                    borderRadius: tokens().rowRadius,
                  }}
                >
                  <View
                    role="button"
                    onPress={() => {
                      if (props.onSelectTab) props.onSelectTab(tab.tabId);
                      else void SigoWebSurface.selectTab(tab.tabId);
                    }}
                  >
                    <Text style={{ color: tokens().fg }}>{tab.title || "Web"}</Text>
                  </View>
                  <View
                    testID={`web-tab-close-${tab.tabId}`}
                    role="button"
                    class="px-1"
                    onPress={() => {
                      if (props.onCloseTab) props.onCloseTab(tab.tabId);
                      else void SigoWebSurface.closeTab(tab.tabId);
                    }}
                  >
                    <Text style={{ color: tokens().fgMuted }}>Close</Text>
                  </View>
                </View>
              ))}
            </View>
            <View
              testID="web-surface-back-to-workbench"
              role="button"
              class="px-2 py-1"
              style={{
                backgroundColor: tokens().fillRegular,
                borderRadius: tokens().rowRadius,
              }}
              onPress={() => {
                if (props.onHide) {
                  props.onHide();
                } else {
                  void SigoWebSurface.hide();
                  void SigoWebSurface.focusPane("");
                }
              }}
            >
              <Text style={{ color: tokens().fgMuted }}>Workbench</Text>
            </View>
          </View>
        ) : null
      }

      {() =>
        showSkeleton() ? (
          <View
            testID="web-surface-skeleton"
            class="flex-1 items-center justify-center gap-2 p-6"
            style={{
              backgroundColor: tokens().surfaceCard,
              borderColor: tokens().lineHair,
              borderWidth: 1,
              borderRadius: tokens().panelRadius,
            }}
          >
            <Text style={{ color: tokens().fg }} class="font-semibold">
              {props.webSurface().peekOpen
                ? props.webSurface().peekTitle || "Loading Explainer"
                : props.webSurface().activeTitle || "Loading Web surface"}
            </Text>
            <Text style={{ color: tokens().fgMuted }}>Loading...</Text>
          </View>
        ) : null
      }

      <NativeWebView
        devOrigin={props.webSurface().devOrigin}
        serviceOrigin={props.webSurface().serviceOrigin}
        accountId={props.webSurface().accountId}
        initialRoute={props.webSurface().activeRoute}
        visible={isShown()}
        class={isShown() ? "flex-1" : ""}
        style={isShown() ? { minHeight: 320 } : { height: 0, width: 0 }}
      />
    </View>
  );
}
