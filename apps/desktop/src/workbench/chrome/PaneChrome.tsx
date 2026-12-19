import { type Accessor, computed, nativeComponent, signal, Text, View } from "nsh";
import {
  type ChatViewModesSnapshot,
  type LayoutShellSnapshot,
  type PaneChromeVm,
  type ShellSnapshot,
  SigoChat,
  SigoLayout,
} from "sigo-native";

import { ChatPane, type PaneViewMode, PaneViewToggle, parseViewModeMap } from "../../chat/index.ts";
import { agentStateColor, workbenchTokens } from "../tokens.ts";

interface PaneSurfaceHandle {
  command(name: string, args?: Record<string, unknown>): void;
}

const PaneSurface = nativeComponent<{
  readonly paneId: string;
  readonly visible?: boolean;
  readonly focused?: boolean;
}>("sigo.pane", { props: ["paneId", "visible", "focused"] });

export interface PaneChromeProps {
  readonly paneId: string;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: Accessor<ShellSnapshot>;
  readonly stageHidden?: Accessor<boolean>;
}

function dispatchLayout(intent: Record<string, unknown>): void {
  void SigoLayout.dispatch(JSON.stringify(intent));
}

/**
 * Native TSX pane chrome (`PaneCard.dc.html`, decision 0115: always renders title row even when
 * solo, decision 0023: never dims unfocused panes) wrapping the Sigo-owned `sigo.pane` Metal view.
 *
 * Uses fine-grained accessors keyed by `paneId` so per-pane metadata changes never remount the
 * live `CAMetalLayer` surface or re-render sibling panes (ADR-0087 sections 2 & 4).
 */
export function PaneChrome(props: PaneChromeProps) {
  const surfaceRef = signal<PaneSurfaceHandle | undefined>(undefined);
  const menuOpen = signal(false);
  const viewModesAccessor = signal<Accessor<ChatViewModesSnapshot> | undefined>(undefined);
  void SigoChat.viewModes().then((sig) => {
    viewModesAccessor.set(sig);
  });

  const pane = computed<PaneChromeVm | undefined>(() =>
    props.layout().panes.find((entry) => entry.paneId === props.paneId),
  );
  const livePane = computed(() =>
    props.snapshot?.().panes.find((entry) => entry.paneId === props.paneId),
  );
  const theme = computed(() => props.layout().theme);
  const tokens = computed(() => workbenchTokens(theme()));
  const terminalId = computed(() => pane()?.terminalId ?? livePane()?.terminalId ?? "");
  const fontSizePx = computed(
    () => livePane()?.fontSizePx ?? props.snapshot?.().terminalFontSizePx ?? 13,
  );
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
  const layoutVisible = computed(() => pane()?.visible ?? true);
  const surfaceVisible = computed(() => livePane()?.visible ?? true);
  const hiddenByStage = computed(() => Boolean(props.stageHidden?.()));
  const showTerminal = computed(
    () => !hiddenByStage() && layoutVisible() && surfaceVisible() && viewMode() === "terminal",
  );
  const showChat = computed(() => !hiddenByStage() && layoutVisible() && viewMode() === "chat");
  const paneVisible = computed(() => showTerminal() || showChat());
  const focused = computed(() => pane()?.focused ?? livePane()?.focused ?? false);

  const focusThisPane = () => {
    if (viewMode() === "terminal") {
      surfaceRef()?.command("focus", {});
    }
    dispatchLayout({ type: "focusPane", paneId: props.paneId });
  };

  const setViewMode = (mode: PaneViewMode) => {
    void SigoChat.setViewMode(props.paneId, terminalId(), mode);
    if (mode === "terminal") {
      surfaceRef()?.command("focus", {});
    }
  };

  return (
    <View
      testID={`pane-card-${props.paneId}`}
      class="flex-1 overflow-hidden"
      style={{
        backgroundColor: tokens().surfacePane,
        borderColor: focused() ? tokens().lineFocus : tokens().lineHair,
        borderWidth: focused() ? 2 : 1,
        borderRadius: tokens().cardRadius,
        visibility: paneVisible() ? "visible" : "hidden",
        pointerEvents: paneVisible() ? "auto" : "none",
      }}
    >
      <View
        testID={`pane-chrome-header-${props.paneId}`}
        class="flex-row items-center justify-between gap-2 px-3 py-1"
        style={{ backgroundColor: tokens().surfaceCard }}
        onPress={focusThisPane}
      >
        <View class="flex-row items-center gap-2">
          <Text
            testID={`pane-title-${props.paneId}`}
            class="font-medium"
            style={{ color: tokens().fg }}
          >
            {() => {
              const current = pane();
              if (!current) return props.paneId;
              return current.title.length > 0 ? current.title : current.terminalId;
            }}
          </Text>
          <Text
            testID={`pane-agent-state-${props.paneId}`}
            style={{
              color: agentStateColor(pane()?.agentState ?? "Idle", props.layout().theme),
            }}
          >
            {() => pane()?.agentState ?? "Idle"}
          </Text>
          <Text testID={`pane-control-state-${props.paneId}`} style={{ color: tokens().fgMuted }}>
            {() => {
              const current = pane();
              if (!current) return "";
              if (current.controlState === "Observing") {
                return current.fitLocked ? "Observing | Fit locked" : "Observing";
              }
              return current.zoomed ? "Zoomed" : "";
            }}
          </Text>
        </View>
        <View class="flex-row items-center gap-2">
          <PaneViewToggle
            paneId={props.paneId}
            mode={viewMode}
            theme={theme}
            onChange={setViewMode}
          />
          <Text testID={`pane-size-${props.paneId}`} style={{ color: tokens().fgSubtle }}>
            {() => {
              const current = pane();
              return current ? `${current.cols}x${current.rows}` : "";
            }}
          </Text>
          <View
            testID={`pane-menu-trigger-${props.paneId}`}
            role="button"
            class="px-2 py-0.5"
            onPress={() => menuOpen.set(!menuOpen())}
          >
            <Text style={{ color: tokens().fgMuted }}>Pane menu</Text>
          </View>
        </View>
      </View>

      {() =>
        menuOpen() ? (
          <View
            testID={`pane-menu-${props.paneId}`}
            class="flex-row flex-wrap gap-2 px-3 py-1"
            style={{ backgroundColor: tokens().surfacePopover }}
          >
            <View
              role="button"
              onPress={() => {
                menuOpen.set(false);
                dispatchLayout({ type: "createSplit", direction: "right" });
              }}
            >
              <Text style={{ color: tokens().fg }}>Split right</Text>
            </View>
            <View
              role="button"
              onPress={() => {
                menuOpen.set(false);
                dispatchLayout({ type: "createSplit", direction: "down" });
              }}
            >
              <Text style={{ color: tokens().fg }}>Split down</Text>
            </View>
            <View
              role="button"
              onPress={() => {
                menuOpen.set(false);
                dispatchLayout({ type: "toggleZoomPane" });
              }}
            >
              <Text style={{ color: tokens().fg }}>Zoom pane</Text>
            </View>
            <View
              role="button"
              onPress={() => {
                menuOpen.set(false);
                dispatchLayout({ type: "copyTerminalId" });
              }}
            >
              <Text style={{ color: tokens().fg }}>Copy terminal ID</Text>
            </View>
            <View
              role="button"
              onPress={() => {
                menuOpen.set(false);
                dispatchLayout({
                  type: "closePane",
                  paneId: props.paneId,
                  disposition: "keep",
                });
              }}
            >
              <Text style={{ color: tokens().fg }}>Close pane (keep running)</Text>
            </View>
            <View
              role="button"
              onPress={() => {
                menuOpen.set(false);
                dispatchLayout({
                  type: "closePane",
                  paneId: props.paneId,
                  disposition: "end",
                });
              }}
            >
              <Text style={{ color: tokens().danger }}>End terminal</Text>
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
            theme={theme}
            fontSizePx={fontSizePx}
            onSwitchToTerminal={() => setViewMode("terminal")}
          />
        </View>
      </View>
    </View>
  );
}
