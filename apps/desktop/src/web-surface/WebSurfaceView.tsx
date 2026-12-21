import { type Accessor, computed, nativeComponent, Text, View } from "nsh";
import type { WebSurfaceSnapshot } from "sigo-native";

const NativeWebView = nativeComponent<{
  readonly devOrigin?: string;
  readonly serviceOrigin?: string;
  readonly accountId?: string;
  readonly visible?: boolean;
  readonly headerInset?: number;
  readonly inspectable?: boolean;
}>("sigo.webview", {
  props: ["devOrigin", "serviceOrigin", "accountId", "visible", "headerInset", "inspectable"],
});

export interface WebSurfaceViewProps {
  readonly webSurface: Accessor<WebSurfaceSnapshot>;
  readonly active?: Accessor<boolean>;
  readonly headerInset?: Accessor<number>;
}

/**
 * Long-lived `sigo.webview` host inside the desktop main stage (ADR-0087, ADR-0093).
 *
 * The native container mounts once per window. WebKit starts on first demand, then the
 * view stays mounted to preserve tabs, drafts, selection, and scroll across switches.
 * A full-page Web surface supplies its own top row.
 */
export function WebSurfaceView(props: WebSurfaceViewProps) {
  const isShown = computed(() =>
    props.active ? props.active() : props.webSurface().presentation.kind !== "workbench",
  );
  const showSkeleton = computed(() => isShown() && !props.webSurface().ready);

  return (
    <View testID="web-surface-host" class="relative flex-1 overflow-hidden bg-surface-ground">
      {() =>
        showSkeleton() ? (
          <View
            testID="web-surface-skeleton"
            class="absolute inset-0 z-10 flex-col bg-surface-ground"
          >
            <View
              class="h-[52px] shrink-0 justify-center px-3"
              style={{ paddingLeft: Math.max(12, props.headerInset?.() ?? 0) }}
            >
              <Text class="text-(--text-body) font-semibold text-fg">
                {props.webSurface().presentation.kind === "peek"
                  ? props.webSurface().peekTitle || "Loading Explainer"
                  : props.webSurface().activeTitle || "Loading Web surface"}
              </Text>
            </View>
            <View class="flex-1 items-center justify-center">
              <Text class="text-(--text-body-sm) text-fg-muted">Loading...</Text>
            </View>
          </View>
        ) : null
      }

      <NativeWebView
        devOrigin={props.webSurface().devOrigin}
        serviceOrigin={props.webSurface().serviceOrigin}
        accountId={props.webSurface().accountId}
        visible={isShown()}
        headerInset={props.headerInset?.() ?? 0}
        class="flex-1"
      />
    </View>
  );
}
