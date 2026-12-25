import { type Accessor, computed, nativeComponent, View } from "nsh";
import { SigoWebSurface, type WebSurfaceSnapshot } from "sigo-native";

import { WebHostStatus } from "./WebHostStatus.tsx";

const NativeWebView = nativeComponent<{
  readonly visible?: boolean;
  readonly headerInset?: number;
  readonly inspectable?: boolean;
}>("sigo.webview", {
  props: ["visible", "headerInset", "inspectable"],
});

export interface WebSurfaceViewProps {
  readonly webSurface: Accessor<WebSurfaceSnapshot>;
  readonly active?: Accessor<boolean>;
  readonly headerInset?: Accessor<number>;
  readonly onRetry?: () => void;
}

function retryLoad() {
  SigoWebSurface.retryLoad();
}

/**
 * Long-lived `sigo.webview` host inside the desktop main stage (ADR-0087, ADR-0093).
 *
 * The native container mounts once per window. WebKit starts on first demand, then the
 * view stays mounted to preserve tabs, drafts, selection, and scroll across switches.
 * A full-page Web surface supplies its own top row.
 */
export function WebSurfaceView(props: WebSurfaceViewProps) {
  const isShown = computed(() => {
    if (props.active) return props.active();
    const { kind } = props.webSurface().presentation;
    return kind === "page" || kind === "peek";
  });
  const phase = computed(() => props.webSurface().host);
  // A dialog has the page meanwhile and says itself how it is doing.
  const inDialog = computed(() => props.webSurface().dialog);
  const showStatus = computed(() => isShown() && !inDialog() && phase().kind !== "ready");
  const title = computed(() => {
    const surface = props.webSurface();
    return (
      (surface.presentation.kind === "peek" ? surface.peekTitle : surface.activeTitle) || "Sigo"
    );
  });

  return (
    <View testID="web-surface-host" class="relative flex-1 overflow-hidden bg-surface-ground">
      {() =>
        showStatus() ? (
          <WebHostStatus
            phase={phase}
            title={title}
            headerInset={() => props.headerInset?.() ?? 0}
            onRetry={props.onRetry ?? retryLoad}
          />
        ) : null
      }

      <NativeWebView
        visible={isShown() || inDialog()}
        headerInset={props.headerInset?.() ?? 0}
        class="flex-1"
      />
    </View>
  );
}
