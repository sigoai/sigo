// Terminal observer screen: notices, connection banner, alert rows, the input area, and the reading text panel.
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { DevRelayTiming } from "./environment/relay-timing.tsx";
import { TerminalConnectionBanner } from "./terminal-connection-banner.tsx";
import { TerminalKeyBarArea, TerminalMessageBoxArea } from "./terminal-input-area.tsx";
import type { ObserverControls } from "./terminal-observer-controls.tsx";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import type { ObserverSession } from "./terminal-observer-session.ts";
import { terminalObserverStyles as styles } from "./terminal-observer-styles.ts";
import { TerminalObserverTerminalView } from "./terminal-observer-terminal-view.tsx";
import { TerminalOtherInput } from "./terminal-other-input.tsx";
import { TerminalToolsMenu } from "./terminal-tools-menu.tsx";
import { Button, Callout, Divider } from "./ui/index.ts";

export function TerminalObserverScreen({
  session,
  controls,
  props,
}: {
  session: ObserverSession;
  controls: ObserverControls;
  props: TerminalObserverProps;
}) {
  const {
    headerHidden = false,
    tablet = false,
    hint,
    onRetry,
    onComputers,
    replyUnconfirmed,
  } = props;
  const visible = props.visible ?? true;
  const {
    clipboard,
    status,
    operation,
    pasteNotice,
    operationError,
    lost,
    connectionNotice,
    connectionIssue,
    lastFrameAt,
    retryExhausted,
    colors,
    screenText,
    setScreenText,
    readingText,
    terminalColors,
  } = session;
  const { bannerVisible, inputVisible, messageBoxVisible, tools, notice } = controls;

  return (
    <View style={styles.observer}>
      {__DEV__ && !headerHidden && props.environment.access && (
        <DevRelayTiming environmentId={props.environment.access.scope.environmentId} />
      )}
      <View
        style={styles.observer}
        accessibilityElementsHidden={readingText}
        importantForAccessibility={readingText ? "no-hide-descendants" : "auto"}
      >
        {headerHidden ? (
          // Keep More reachable above the landscape keyboard when the native bar is hidden.
          <View style={[styles.compactHeader, { backgroundColor: terminalColors.background }]}>
            <TerminalToolsMenu tools={tools} />
          </View>
        ) : (
          (notice !== undefined || tools.feedback !== null) && (
            // Content below the native bar: "X just typed" and copy feedback (IOSTerminal note row).
            <View style={styles.noticeRow}>
              {notice}
              {tools.feedback}
            </View>
          )
        )}
        {tools.sheet}
        {hint !== undefined && (
          <View style={styles.hint}>
            <Text className="text-label text-fg-muted">{hint}</Text>
          </View>
        )}
        {bannerVisible && (
          <TerminalConnectionBanner
            issue={
              connectionIssue ?? {
                kind:
                  status === "failed"
                    ? "failed"
                    : status === "unavailable"
                      ? "unavailable"
                      : "disconnected",
              }
            }
            lastFrameAt={lastFrameAt}
            reconnecting={connectionNotice === "reconnecting"}
            retryExhausted={retryExhausted}
            onRetry={onRetry}
            onComputers={
              tablet
                ? undefined
                : onComputers &&
                  (() => {
                    clipboard.current?.cancel();
                    onComputers();
                  })
            }
          />
        )}
        {pasteNotice && (
          <View style={styles.alertRow}>
            <Callout tone="warning" alert testID="terminal-paste-notice">
              {pasteNotice}
            </Callout>
          </View>
        )}
        {operationError && (
          <View style={styles.alertRow}>
            <Callout tone="destructive" alert testID="terminal-operation-error">
              {operationError}
            </Callout>
          </View>
        )}
        {replyUnconfirmed && (status !== "observing" || operation !== "send") && (
          <View style={styles.alertRow}>
            <Callout tone="warning" alert testID="terminal-reply-unconfirmed">
              Could not confirm whether the reply was delivered. Check the terminal first.
            </Callout>
          </View>
        )}
        <View style={styles.terminalColumn}>
          <TerminalObserverTerminalView session={session} controls={controls} props={props} />
          {(lost || messageBoxVisible) && (
            <View
              testID="terminal-overlay"
              pointerEvents="box-none"
              style={[styles.terminalOverlay, { backgroundColor: colors.surfaceCanvas }]}
            >
              {lost && <TerminalOtherInput holder={lost.holder} />}
              {messageBoxVisible && (
                <TerminalMessageBoxArea session={session} controls={controls} visible={visible} />
              )}
            </View>
          )}
        </View>
        {inputVisible && <TerminalKeyBarArea session={session} controls={controls} />}
      </View>
      {readingText && (
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.textPanel,
            { backgroundColor: colors.surfaceCanvas },
          ]}
          accessibilityViewIsModal
        >
          <Button size="regular" variant="secondary" onPress={() => setScreenText(undefined)}>
            Back to terminal
          </Button>
          <Divider />
          <ScrollView contentContainerStyle={styles.textContent}>
            <Text selectable style={{ color: colors.fg }}>
              {screenText || "No text on screen."}
            </Text>
          </ScrollView>
        </View>
      )}
    </View>
  );
}
