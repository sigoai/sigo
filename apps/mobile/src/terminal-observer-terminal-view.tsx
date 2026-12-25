// Terminal observer native frame: the mounted libghostty view, flow reading layer, pinch preview, and frame states.
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";

import { keyboardLift } from "./terminal-keyboard-fit.ts";
import type { ObserverControls } from "./terminal-observer-controls.tsx";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import type { ObserverSession } from "./terminal-observer-session.ts";
import { terminalObserverStyles as styles } from "./terminal-observer-styles.ts";
import { NativeTerminal } from "./terminal-observer-surface.ts";
import { TerminalViewportScroll } from "./terminal-viewport-scroll.tsx";
import { decodeTerminalModes, StatePanel } from "./ui/index.ts";
import { TerminalFlowView } from "./ui/patterns/terminal-flow/TerminalFlowView.tsx";
import { BrandLoadingMark } from "./ui/primitives/brand-loading-mark/BrandLoadingMark.tsx";

export function TerminalObserverTerminalView({
  session,
  controls,
  props,
}: {
  session: ObserverSession;
  controls: ObserverControls;
  props: TerminalObserverProps;
}) {
  const {
    terminal,
    flowView,
    getReadingPosition,
    saveReadingPosition,
    clipboard: clipboardRef,
    metrics: metricsRef,
    bounds: boundsRef,
    waiting: waitingRef,
    setReady,
    measureGrid,
    fontGesture,
    previewFontSize,
    fontScale,
    baseFontPoints,
    terminalColors,
    terminalElevation,
    displayedFlow,
    observedGrid,
    preferredGrid,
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
    keysDuringReconnect,
    lastFrameAt,
    active,
    visible,
    latestModes: latestModesRef,
    setTerminalModes,
    setFrameHeight,
    setScreenText,
  } = session;
  const { sendDisabled, bannerVisible, showCenteredLoading, loadingLabel } = controls;
  const { onTerminalModes } = props;
  const [contentRows, setContentRows] = useState<number>();

  return (
    /* Fixed key: conditional sibling banners/alerts must not cause React to remount the native terminal and lose the last frame. */
    <View key="terminal-frame" testID="terminal-frame" style={styles.terminalFrame}>
      <GestureDetector gesture={fontGesture}>
        <View style={[styles.terminalPane, { backgroundColor: terminalColors.background }]}>
          <TerminalViewportScroll
            grid={
              !displayedFlow && ((status === "observing" && !controlling) || reconnectingWithFrame)
                ? observedGrid && {
                    cols: observedGrid.cols,
                    cellWidth: observedGrid.cellWidth * fontScale,
                  }
                : undefined
            }
            onLayout={({ nativeEvent }) => {
              boundsRef.current = nativeEvent.layout;
              setFrameHeight(nativeEvent.layout.height);
              measureGrid();
            }}
            covered={displayedFlow !== undefined}
          >
            <ScrollView
              nestedScrollEnabled
              pinchGestureEnabled={false}
              scrollEnabled={!scrollHistory}
            >
              <View
                style={{
                  width: viewport.width * fontScale,
                  height: viewport.height * fontScale,
                  ...(bottomAligned && {
                    marginTop: -keyboardLift({
                      height: viewport.height * fontScale,
                      frameHeight,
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
                  onInput={({ nativeEvent }) => sendKeys(nativeEvent.data)}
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
                    setReady(true);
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
          {displayedFlow && observedGrid && preferredGrid && baseFontPoints !== undefined && (
            <TerminalFlowView
              ref={flowView}
              getReadingPosition={getReadingPosition}
              saveReadingPosition={saveReadingPosition}
              pixel={observedGrid.pixel}
              flow={displayedFlow}
              cellWidth={observedGrid.cellWidth * fontScale}
              cellHeight={observedGrid.cellHeight * fontScale}
              fontPoints={Math.min(baseFontPoints, observedGrid.cellWidth / 0.6) * fontScale}
              visibleRows={preferredGrid.rows}
              background={terminalColors.background}
              foreground={terminalColors.foreground}
              onReadText={(text) => {
                clipboardRef.current?.cancel();
                setScreenText(text);
              }}
              {...(terminalTakesKeys &&
                !sendDisabled && {
                  onFocusInput: () => {
                    void terminal.current?.focusObservedInput().catch(() => undefined);
                  },
                })}
            />
          )}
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
                className="items-center gap-0.5 rounded-banner bg-surface-tooltip px-5 py-3"
                style={{ boxShadow: terminalElevation.overlay }}
              >
                <Text className="text-headline font-semibold tabular-nums text-fg-on-tooltip">
                  {`${previewFontSize} pt`}
                </Text>
                <Text className="text-caption text-fg-on-tooltip opacity-80">This phone only</Text>
              </View>
            </View>
          )}
        </View>
      </GestureDetector>
      {showCenteredLoading && (
        <View
          testID="terminal-loading"
          accessible
          accessibilityLabel={loadingLabel}
          accessibilityRole="progressbar"
          accessibilityLiveRegion="polite"
          accessibilityState={{ busy: true }}
          style={[StyleSheet.absoluteFill, { backgroundColor: terminalColors.background }]}
          className="items-center justify-center gap-4"
        >
          <BrandLoadingMark size="centered" active={active && visible} />
          <Text className="text-body text-fg-muted">{loadingLabel}</Text>
        </View>
      )}
      {(status === "failed" || status === "unavailable") && lastFrameAt === undefined && (
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.emptyFrame,
            { backgroundColor: terminalColors.background },
          ]}
        >
          <StatePanel
            fill
            testID="terminal-no-frame"
            title="No terminal frame yet"
            message={
              status === "unavailable"
                ? "This terminal link is no longer available and there is no previous frame to show. Return to Computers to reopen it."
                : "Initial connection failed and there is no previous frame to show. Check the computer and network, then reconnect."
            }
          />
        </View>
      )}
    </View>
  );
}
