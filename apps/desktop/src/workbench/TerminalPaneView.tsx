import { type Accessor, computed, nativeComponent, signal, Text, View } from "nsh";
import { type PaneSummarySnapshot, type ShellSnapshot, SigoShell } from "sigo-native";

import { TerminalSearchBar, ViewportScrollPill } from "../terminal/index.ts";
import { workbenchTokens } from "./tokens.ts";

interface PaneSurfaceHandle {
  command(name: string, args?: Record<string, unknown>): void;
}

const PaneSurface = nativeComponent<{
  readonly paneId: string;
  readonly visible?: boolean;
  readonly focused?: boolean;
}>("sigo.pane", { props: ["paneId", "visible", "focused"] });

export interface TerminalPaneViewProps {
  readonly paneId: string;
  readonly snapshot: Accessor<ShellSnapshot>;
}

/**
 * Thin TSX wrapper placing the native `sigo.pane` Metal surface and rendering only plain
 * view-model metadata via fine-grained accessors so snapshot updates never remount the native
 * `CAMetalLayer` view. Terminal bytes never enter JavaScript (ADR-0087 section 2).
 */
export function TerminalPaneView(props: TerminalPaneViewProps) {
  const surfaceRef = signal<PaneSurfaceHandle | undefined>(undefined);

  const pane = computed<PaneSummarySnapshot | undefined>(() =>
    props.snapshot().panes.find((entry) => entry.paneId === props.paneId),
  );
  const visible = computed(() => pane()?.visible ?? true);
  const focused = computed(() => pane()?.focused ?? false);
  const isObserving = computed(() => pane()?.controlState === "Observing");
  const otherHolder = computed(() => pane()?.otherHolder ?? "");
  const viewerPresenceLabel = computed(() => pane()?.viewerPresenceLabel ?? "");
  const tokens = workbenchTokens("dark");

  const focusSurface = () => {
    surfaceRef()?.command("focus", {});
  };

  const takeControl = () => {
    focusSurface();
    void SigoShell.dispatch(JSON.stringify({ type: "takeControl", paneId: props.paneId }));
  };

  return (
    <View
      testID={`terminal-pane-${props.paneId}`}
      class="flex-1 overflow-hidden rounded-md"
      style={{
        visibility: visible() ? "visible" : "hidden",
        pointerEvents: visible() ? "auto" : "none",
      }}
    >
      <View
        testID={`terminal-pane-header-${props.paneId}`}
        class="flex-row items-center justify-between px-3 py-1"
        onPress={focusSurface}
      >
        <Text class="font-medium">
          {() => {
            const current = pane();
            if (!current) return props.paneId;
            return current.title.length > 0 ? current.title : current.terminalId;
          }}
        </Text>
        <View class="flex-row items-center gap-2">
          {() => {
            const presence = viewerPresenceLabel();
            if (presence.length === 0) return null;
            return (
              <Text
                testID={`terminal-pane-presence-${props.paneId}`}
                style={{ color: tokens.fgMuted }}
              >
                {presence}
              </Text>
            );
          }}
          <Text>
            {() => {
              const current = pane();
              return current ? `${current.cols}x${current.rows} | ${current.controlState}` : "";
            }}
          </Text>
        </View>
      </View>
      {() =>
        isObserving() ? (
          <View
            testID={`terminal-pane-observing-${props.paneId}`}
            class="flex-row items-center justify-between gap-2 px-3 py-1"
            style={{ backgroundColor: tokens.surfaceCard }}
          >
            <Text style={{ color: tokens.fgMuted }}>
              {otherHolder().length > 0
                ? `Observing | ${otherHolder()} is in control`
                : "Observing | Type or click Take control"}
            </Text>
            <View
              testID={`terminal-pane-take-control-${props.paneId}`}
              role="button"
              class="px-2 py-0.5"
              style={{
                backgroundColor: tokens.fillRegular,
                borderRadius: tokens.rowRadius,
              }}
              onPress={takeControl}
            >
              <Text style={{ color: tokens.fg }}>Take control</Text>
            </View>
          </View>
        ) : null
      }
      <View class="relative flex-1">
        <PaneSurface
          ref={(node: PaneSurfaceHandle) => {
            surfaceRef.set(node);
            if (focused()) {
              node.command("focus", {});
            }
          }}
          paneId={props.paneId}
          visible={visible()}
          focused={focused()}
          class="flex-1"
        />
        <TerminalSearchBar pane={pane} onFocusTerminal={focusSurface} />
        <ViewportScrollPill pane={pane} />
      </View>
    </View>
  );
}
