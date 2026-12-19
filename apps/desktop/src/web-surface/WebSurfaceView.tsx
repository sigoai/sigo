import { type Accessor, computed, nativeComponent, Text, View } from "nsh";
import type { WebSurfaceSnapshot } from "sigo-native";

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
  readonly active?: Accessor<boolean>;
}

/**
 * Long-lived pre-warmed `sigo.webview` host inside `DeskShell`'s Main Stage (ADR-0087 §5,
 * SIGO-1059, SIGO-1104).
 *
 * Mounted once per window and hidden (never unmounted) when a native Terminal or Chat workbench
 * tab is active. Does not draw its own tab strip or take over the window chrome: the persistent
 * 44px TitleBar and 264px Sidebar remain mounted around it.
 */
export function WebSurfaceView(props: WebSurfaceViewProps) {
  const isShown = computed(() =>
    props.active
      ? props.active() || props.webSurface().peekOpen
      : props.webSurface().visible || props.webSurface().peekOpen,
  );
  const showSkeleton = computed(() => isShown() && !props.webSurface().ready);

  return (
    <View
      testID="web-surface-host"
      class="relative flex-1 overflow-hidden bg-surface-pane rounded-(--radius-card) corner-squircle"
    >
      {() =>
        showSkeleton() ? (
          <View
            testID="web-surface-skeleton"
            class="absolute inset-0 z-10 items-center justify-center gap-2 p-6 bg-surface-card"
          >
            <Text class="text-(--text-body) font-semibold text-fg">
              {props.webSurface().peekOpen
                ? props.webSurface().peekTitle || "Loading Explainer"
                : props.webSurface().activeTitle || "Loading Web surface"}
            </Text>
            <Text class="text-(--text-body-sm) text-fg-muted">Loading...</Text>
          </View>
        ) : null
      }

      <NativeWebView
        devOrigin={props.webSurface().devOrigin}
        serviceOrigin={props.webSurface().serviceOrigin}
        accountId={props.webSurface().accountId}
        initialRoute={props.webSurface().activeRoute}
        visible={isShown()}
        class="flex-1"
      />
    </View>
  );
}
