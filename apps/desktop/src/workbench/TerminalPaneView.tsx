import { type Accessor, computed, nativeComponent, signal, Text, View } from "nsh";
import {
  type ChatViewModesSnapshot,
  type PaneSummarySnapshot,
  type ShellSnapshot,
  SigoChat,
  SigoShell,
} from "sigo-native";

import { ChatPane, type PaneViewMode, PaneViewToggle, parseViewModeMap } from "../chat/index.ts";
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
 * Thin TSX wrapper placing the native `sigo.pane` Metal surface and same-pane `ChatPane` with
 * visibility-only swapping (zero unmount so Terminal <-> Chat toggle stays < 100 ms; ADR-0086,
 * ADR-0087). Terminal bytes never enter JavaScript, and Chat streaming updates flow per-session
 * without re-rendering terminal panes.
 */
export function TerminalPaneView(props: TerminalPaneViewProps) {
  const surfaceRef = signal<PaneSurfaceHandle | undefined>(undefined);
  const viewModesAccessor = signal<Accessor<ChatViewModesSnapshot> | undefined>(undefined);
  void SigoChat.viewModes().then((sig) => {
    viewModesAccessor.set(sig);
  });

  const pane = computed<PaneSummarySnapshot | undefined>(() =>
    props.snapshot().panes.find((entry) => entry.paneId === props.paneId),
  );
  const terminalId = computed(() => pane()?.terminalId ?? "");
  const fontSizePx = computed(() => pane()?.fontSizePx ?? props.snapshot().terminalFontSizePx);
  const viewMode = computed<PaneViewMode>(() => {
    const modes = viewModesAccessor()?.();
    if (modes) {
      const byPane = parseViewModeMap(modes.paneModesJson)[props.paneId];
      if (byPane) return byPane;
      const tid = terminalId();
      if (tid.length > 0) {
        const byTerm = parseViewModeMap(modes.terminalPrefsJson)[tid];
        if (byTerm) return byTerm;
      }
    }
    return "terminal";
  });
  const visible = computed(() => pane()?.visible ?? true);
  const focused = computed(() => pane()?.focused ?? false);
  const showTerminal = computed(() => visible() && viewMode() === "terminal");
  const showChat = computed(() => viewMode() === "chat");
  const isObserving = computed(() => pane()?.controlState === "Observing");
  const otherHolder = computed(() => pane()?.otherHolder ?? "");
  const viewerPresenceLabel = computed(() => pane()?.viewerPresenceLabel ?? "");
  const tokens = workbenchTokens("dark");

  const focusSurface = () => {
    if (viewMode() === "terminal") {
      surfaceRef()?.command("focus", {});
    }
  };

  const setViewMode = (mode: PaneViewMode) => {
    void SigoChat.setViewMode(props.paneId, terminalId(), mode);
    if (mode === "terminal") {
      surfaceRef()?.command("focus", {});
    }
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
        visibility: visible() || showChat() ? "visible" : "hidden",
        pointerEvents: visible() || showChat() ? "auto" : "none",
      }}
    >
      <View
        testID={`terminal-pane-header-${props.paneId}`}
        class="flex-row items-center justify-between px-3 py-1"
        onPress={focusSurface}
      >
        <Text class="font-medium" style={{ color: tokens.fg }}>
          {() => {
            const current = pane();
            if (!current) return props.paneId;
            return current.title.length > 0 ? current.title : current.terminalId;
          }}
        </Text>
        <View class="flex-row items-center gap-2">
          <PaneViewToggle
            paneId={props.paneId}
            mode={viewMode}
            theme={() => "dark"}
            onChange={setViewMode}
          />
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
          <Text style={{ color: tokens.fgMuted }}>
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
        <View
          testID={`terminal-surface-slot-${props.paneId}`}
          class="flex-1"
          style={{
            visibility: showTerminal() ? "visible" : "hidden",
            pointerEvents: showTerminal() ? "auto" : "none",
          }}
        >
          <PaneSurface
            ref={(node: PaneSurfaceHandle) => {
              surfaceRef.set(node);
              if (focused() && showTerminal()) {
                node.command("focus", {});
              }
            }}
            paneId={props.paneId}
            visible={showTerminal()}
            focused={focused() && showTerminal()}
            class="flex-1"
          />
          <TerminalSearchBar pane={pane} onFocusTerminal={focusSurface} />
          <ViewportScrollPill pane={pane} />
        </View>
        <View
          testID={`chat-surface-slot-${props.paneId}`}
          class="absolute inset-0 flex-1"
          style={{
            visibility: showChat() ? "visible" : "hidden",
            pointerEvents: showChat() ? "auto" : "none",
          }}
        >
          <ChatPane
            paneId={props.paneId}
            terminalId={terminalId}
            active={showChat}
            theme={() => "dark"}
            fontSizePx={fontSizePx}
            onSwitchToTerminal={() => setViewMode("terminal")}
          />
        </View>
      </View>
    </View>
  );
}
