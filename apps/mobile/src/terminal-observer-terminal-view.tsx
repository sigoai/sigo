// Terminal observer native frame: the mounted libghostty view, pinch preview, and how it opens.
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";

import { keyboardLift } from "./terminal-keyboard-fit.ts";
import type { ObserverControls } from "./terminal-observer-controls.tsx";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import type { ObserverSession } from "./terminal-observer-session.ts";
import { terminalObserverStyles as styles } from "./terminal-observer-styles.ts";
import { NativeTerminal } from "./terminal-observer-surface.ts";
import { TERMINAL_MARGIN, TerminalViewportScroll } from "./terminal-viewport-scroll.tsx";
import { decodeTerminalModes, TerminalBones } from "./ui/index.ts";

export function TerminalObserverTerminalView({
  session,
  controls,
  props,
  covered,
}: {
  session: ObserverSession;
  controls: ObserverControls;
  props: TerminalObserverProps;
  /** How much of the end of the terminal a note, the answers or the message box lie over. */
  covered: number;
}) {
  const {
    terminal,
    metrics: metricsRef,
    bounds: boundsRef,
    waiting: waitingRef,
    measureGrid,
    fontGesture,
    previewFontSize,
    fontScale,
    terminalColors,
    terminalElevation,
    observedGrid,
    opening,
    viewport,
    frameHeight,
    bottomAligned,
    scrollHistory,
    status,
    controlling,
    reconnectingWithFrame,
    terminalTakesKeys,
    modifierKeys,
    sendKeys,
    holdInput,
    keysDuringReconnect,
    lastFrameAt,
    latestModes: latestModesRef,
    setTerminalModes,
    setFrameHeight,
    setScreenText,
    setScrolledUp,
  } = session;
  const { sendDisabled, bannerVisible, showCenteredLoading } = controls;
  const { onTerminalModes } = props;
  const [contentRows, setContentRows] = useState<number>();
  const height = viewport.height * fontScale;
  // At this phone's size the last lines move above what lies over them. A terminal with the size of another window
  // scrolls, so it gets room at its end instead.
  // The canvas is up to half a line taller than its rows, so the rows are what is compared.
  const rowsHeight = observedGrid
    ? observedGrid.rows * observedGrid.cellHeight * fontScale
    : height;
  const fits = bottomAligned || rowsHeight <= frameHeight + 1;

  return (
    /* Fixed key: conditional sibling banners/alerts must not cause React to remount the native terminal and lose the last frame. */
    <View key="terminal-frame" testID="terminal-frame" style={styles.terminalFrame}>
      <GestureDetector gesture={fontGesture}>
        <View style={[styles.terminalPane, { backgroundColor: terminalColors.background }]}>
          <TerminalViewportScroll
            grid={
              (status === "observing" && !controlling) || reconnectingWithFrame
                ? observedGrid && {
                    cols: observedGrid.cols,
                    cellWidth: observedGrid.cellWidth * fontScale,
                  }
                : undefined
            }
            onLayout={({ nativeEvent }) => {
              const { width, height: frame } = nativeEvent.layout;
              boundsRef.current = { width: width - 2 * TERMINAL_MARGIN, height: frame };
              setFrameHeight(frame);
              measureGrid();
            }}
          >
            <ScrollView
              nestedScrollEnabled
              pinchGestureEnabled={false}
              scrollEnabled={!scrollHistory}
              contentContainerStyle={{
                paddingHorizontal: TERMINAL_MARGIN,
                paddingBottom: fits ? 0 : covered,
              }}
            >
              <View
                style={{
                  width: viewport.width * fontScale,
                  height,
                  ...(fits && {
                    marginTop: -keyboardLift({
                      height,
                      frameHeight: frameHeight - covered,
                      contentHeight:
                        contentRows !== undefined && observedGrid
                          ? contentRows * observedGrid.cellHeight * fontScale
                          : undefined,
                    }),
                  }),
                }}
              >
                <NativeTerminal
                  // Hardware keys may queue while the current terminal stream reconnects.
                  readOnly={!terminalTakesKeys || (sendDisabled && !keysDuringReconnect)}
                  // Core answers terminal queries on behalf of mobile clients.
                  allowTerminalReplies={false}
                  onInput={({ nativeEvent }) => sendKeys(nativeEvent.data, nativeEvent.scroll)}
                  onHeldInput={({ nativeEvent }) => holdInput(nativeEvent)}
                  holdsLines={props.shell}
                  scrollsProgram={controlling === true}
                  onScrolledUp={({ nativeEvent }) => setScrolledUp(nativeEvent.scrolledUp)}
                  modifiers={modifierKeys.modifiers}
                  onModifiersUsed={modifierKeys.release}
                  // Terminal palette follows the device-local terminal scheme (or active appearance when set to "theme").
                  theme={{
                    background: terminalColors.background,
                    foreground: terminalColors.foreground,
                    cursorColor: terminalColors.foreground,
                    palette: terminalColors.ansi,
                  }}
                  style={[
                    viewport,
                    {
                      position: "absolute",
                      transform: [{ scale: fontScale }],
                      transformOrigin: "top left",
                    },
                  ]}
                  ref={terminal}
                  onResize={({ nativeEvent }) => {
                    if (
                      !(
                        nativeEvent.cellWidth > 0 &&
                        nativeEvent.cellHeight > 0 &&
                        nativeEvent.pixel > 0
                      )
                    )
                      return;
                    metricsRef.current = nativeEvent;
                    waitingRef.current?.(nativeEvent);
                    measureGrid();
                  }}
                  onContentRows={({ nativeEvent }) => setContentRows(nativeEvent.rows)}
                  onTextSelection={({ nativeEvent }) => setScreenText(nativeEvent.text)}
                  onTerminalModes={({ nativeEvent }) => {
                    const modes = decodeTerminalModes(nativeEvent);
                    if (!modes) return;
                    latestModesRef.current = modes;
                    setTerminalModes(modes);
                    onTerminalModes?.(modes);
                  }}
                />
              </View>
            </ScrollView>
          </TerminalViewportScroll>
          {lastFrameAt !== undefined && bannerVisible && (
            // Native terminal is a Metal surface: do not apply opacity to its container (prevents rendering); dim with a matching translucent scrim.
            <View
              testID="terminal-frame-scrim"
              pointerEvents="none"
              style={[
                StyleSheet.absoluteFill,
                styles.frameScrim,
                { backgroundColor: terminalColors.background },
              ]}
            />
          )}
          {previewFontSize !== undefined && (
            <View pointerEvents="none" style={styles.zoomOverlay}>
              <View
                testID="terminal-font-size"
                className="items-center gap-0.5 rounded-grouped bg-surface-modal px-6 py-3.5"
                style={{ boxShadow: terminalElevation.overlay }}
              >
                <Text className="text-display-sm font-bold tabular-nums text-fg">
                  {`${previewFontSize} pt`}
                </Text>
                <Text className="text-body text-fg-muted">On this phone only</Text>
              </View>
            </View>
          )}
        </View>
      </GestureDetector>
      {opening && (
        // The first screen at another device's width stays out of sight, also while the opening is quiet about a retry.
        <View
          testID="terminal-cover"
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: terminalColors.background }]}
        />
      )}
      {showCenteredLoading && (
        <View
          testID="terminal-loading"
          accessible
          accessibilityLabel="Opening terminal"
          accessibilityRole="progressbar"
          accessibilityLiveRegion="polite"
          accessibilityState={{ busy: true }}
          style={[StyleSheet.absoluteFill, { backgroundColor: terminalColors.background }]}
        >
          <TerminalBones />
        </View>
      )}
    </View>
  );
}
