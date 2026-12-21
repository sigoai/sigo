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
 * Demand-allocated long-lived `sigo.webview` host inside `DeskShell`'s Main Stage (ADR-0093,
 * SIGO-1059, SIGO-1104, SIGO-1150).
 *
 * Terminal-only launch leaves WebKit unallocated: the native view mounts on the first explicit
 * open, Explainer Peek, or restored visible Web surface, then stays mounted hidden for the
 * lifetime of the open window so tabs, drafts, selection, and scroll survive tab switches. The
 * skeleton is rendered synchronously from the typed snapshot before WebKit is ready.
 */
export function WebSurfaceView(props: WebSurfaceViewProps) {
  const isShown = computed(() =>
    props.active
      ? props.active() || props.webSurface().peekOpen
      : props.webSurface().visible || props.webSurface().peekOpen,
  );
  // Sticky per-window demand latch: once shown, keep the native view mounted hidden so open tabs
  // and edited drafts survive tab switches until the window closes and unmounts this subtree.
  const mountNative = computed((previous: boolean | undefined) => previous === true || isShown());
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

      {() =>
        mountNative() ? (
          <NativeWebView
            devOrigin={props.webSurface().devOrigin}
            serviceOrigin={props.webSurface().serviceOrigin}
            accountId={props.webSurface().accountId}
            initialRoute={props.webSurface().activeRoute}
            visible={isShown()}
            class="flex-1"
          />
        ) : null
      }
    </View>
  );
}
