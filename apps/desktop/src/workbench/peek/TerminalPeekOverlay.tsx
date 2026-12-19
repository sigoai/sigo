import {
  type Accessor,
  computed,
  createAnimatedValue,
  effect,
  nativeComponent,
  reduceMotion,
  Text,
  View,
} from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { agentStateColor, WORKBENCH_SPRING, workbenchTokens } from "../tokens.ts";

const PeekSurface = nativeComponent<{
  readonly paneId: string;
  readonly visible?: boolean;
  readonly focused?: boolean;
}>("sigo.pane", { props: ["paneId", "visible", "focused"] });

export interface TerminalPeekOverlayProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
}

function dispatchLayout(intent: Record<string, unknown>): void {
  void SigoLayout.dispatch(JSON.stringify(intent));
}

/**
 * Floating Terminal Peek dialog aligned with `TerminalPeek.dc.html` (`observing`, `fitted`,
 * `control`, `exited`, `loading`, `nested`, `menu`) in both dark and light themes (`DP-064..071`).
 *
 * Uses NSH `AnimatedValue` for entrance opacity (snapping under `reduceMotion`) so Peek
 * transitions stay off the QuickJS per-frame path (Gate 9).
 */
export function TerminalPeekOverlay(props: TerminalPeekOverlayProps) {
  const peek = computed(() => props.layout().peek);
  const tokens = computed(() => workbenchTokens(props.layout().theme));
  const opacityAnim = createAnimatedValue(props.layout().peek.open ? 1 : 0);
  let lastOpen = props.layout().peek.open;

  effect(() => {
    const open = peek().open;
    if (open === lastOpen) return;
    lastOpen = open;
    const target = open ? 1 : 0;
    if (reduceMotion()) {
      opacityAnim.set(target);
    } else {
      void opacityAnim.spring(target, WORKBENCH_SPRING);
    }
  });

  return (
    <View testID="terminal-peek-slot">
      {() => {
        const current = peek();
        if (!current.open) return null;
        return (
          <View
            testID="terminal-peek-dialog"
            class="gap-2 p-3"
            style={{
              backgroundColor: tokens().surfaceModal,
              borderColor: tokens().lineHair,
              borderWidth: 1,
              borderRadius: tokens().panelRadius,
              opacity: opacityAnim,
            }}
          >
            <View testID="terminal-peek-header" class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <Text
                  testID="terminal-peek-title"
                  class="font-semibold"
                  style={{ color: tokens().fg }}
                >
                  {current.title}
                </Text>
                <Text
                  testID="terminal-peek-status"
                  style={{ color: agentStateColor(current.agentState, props.layout().theme) }}
                >
                  {current.agentState}
                </Text>
                {current.parentTitle.length > 0 ? (
                  <View
                    testID="terminal-peek-parent-link"
                    role="button"
                    onPress={() => dispatchLayout({ type: "peekNavigateParent" })}
                  >
                    <Text style={{ color: tokens().accent }}>{`from ${current.parentTitle}`}</Text>
                  </View>
                ) : null}
              </View>

              <View class="flex-row items-center gap-2">
                <View
                  testID="terminal-peek-pin"
                  role="button"
                  class="px-2 py-1"
                  style={{
                    backgroundColor: tokens().fillSelected,
                    borderRadius: tokens().rowRadius,
                  }}
                  onPress={() => dispatchLayout({ type: "pinPeek", direction: "right" })}
                >
                  <Text style={{ color: tokens().fg }}>Open as pane</Text>
                </View>
                <View
                  testID="terminal-peek-more"
                  role="button"
                  class="px-2 py-1"
                  onPress={() => dispatchLayout({ type: "peekToggleMenu" })}
                >
                  <Text style={{ color: tokens().fgMuted }}>More actions</Text>
                </View>
                <View
                  testID="terminal-peek-close"
                  role="button"
                  class="px-2 py-1"
                  onPress={() => dispatchLayout({ type: "closePeek" })}
                >
                  <Text style={{ color: tokens().fgMuted }}>Close peek</Text>
                </View>
              </View>
            </View>

            {current.menuOpen ? (
              <View
                testID="terminal-peek-menu"
                class="flex-row items-center gap-2 px-2 py-1"
                style={{ backgroundColor: tokens().surfacePopover }}
              >
                <View
                  testID="terminal-peek-copy-id"
                  role="button"
                  onPress={() => dispatchLayout({ type: "copyTerminalId" })}
                >
                  <Text style={{ color: tokens().fg }}>
                    {`Copy terminal ID (${current.terminalId})`}
                  </Text>
                </View>
              </View>
            ) : null}

            <View
              testID="terminal-peek-strip"
              class="flex-row items-center justify-between px-2 py-1"
              style={{ backgroundColor: tokens().surfaceCard }}
            >
              <Text style={{ color: tokens().fgMuted }}>
                {current.exited
                  ? `Last screen | exit code ${current.hasExitCode ? current.exitCode : 0}`
                  : current.controlMode === "Controlled"
                    ? "You took control"
                    : "Observing | type to take control"}
              </Text>
              <View class="flex-row items-center gap-2">
                <Text style={{ color: tokens().fgSubtle }}>
                  {`${current.cols}x${current.rows}`}
                </Text>
                <View
                  testID="terminal-peek-fit-toggle"
                  role="button"
                  onPress={() => dispatchLayout({ type: "peekToggleFit" })}
                >
                  <Text style={{ color: tokens().accent }}>
                    {current.fitMode === "fitted" ? "Actual size" : "Fit view"}
                  </Text>
                </View>
              </View>
            </View>

            {current.loading ? (
              <View testID="terminal-peek-loading" class="px-2 py-4">
                <Text style={{ color: tokens().fgMuted }}>Connecting to the terminal</Text>
              </View>
            ) : null}

            <PeekSurface
              paneId={current.paneId}
              visible={current.open}
              focused={current.controlMode === "Controlled"}
              style={{ minHeight: 240 }}
              class="flex-1"
            />

            {current.helpers.length > 0 ? (
              <View testID="terminal-peek-helpers" class="flex-row flex-wrap items-center gap-2">
                {current.helpers.map((helper) => (
                  <View
                    testID={`terminal-peek-helper-${helper.terminalId}`}
                    role="button"
                    class="px-2 py-1"
                    style={{
                      backgroundColor: tokens().fillRegular,
                      borderRadius: tokens().rowRadius,
                    }}
                    onPress={() =>
                      dispatchLayout({
                        type: "peekBrowseHelper",
                        terminalId: helper.terminalId,
                        title: helper.title,
                      })
                    }
                  >
                    <Text style={{ color: tokens().fg }}>{helper.title}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        );
      }}
    </View>
  );
}
