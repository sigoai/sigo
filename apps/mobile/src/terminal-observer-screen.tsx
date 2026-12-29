// Terminal observer screen: alert rows, the terminal with what stands over its end, the input area, and the reading
// text panel.
import { useState } from "react";
import { View } from "react-native";

import { DevRelayTiming } from "./environment/relay-timing.tsx";
import { useTerminalGround } from "./platform/theme/useTerminalPalette.ts";
import { TerminalKeyBarArea, TerminalMessageBoxArea } from "./terminal-input-area.tsx";
import type { ObserverControls } from "./terminal-observer-controls.tsx";
import { TerminalFoot } from "./terminal-observer-foot.tsx";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import type { ObserverSession } from "./terminal-observer-session.ts";
import { terminalObserverStyles as styles } from "./terminal-observer-styles.ts";
import { TerminalObserverTerminalView } from "./terminal-observer-terminal-view.tsx";
import { TerminalTextPanel } from "./terminal-text-panel.tsx";
import { TerminalToolsMenu } from "./terminal-tools-menu.tsx";
import { Callout, JumpToLatest } from "./ui/index.ts";

export function TerminalObserverScreen({
  session,
  controls,
  props,
}: {
  session: ObserverSession;
  controls: ObserverControls;
  props: TerminalObserverProps;
}) {
  const { headerHidden = false, replyUnconfirmed } = props;
  const visible = props.visible ?? true;
  const {
    status,
    operation,
    pasteNotice,
    operationError,
    colors,
    screenText,
    setScreenText,
    readingText,
    terminalColors,
    scrolledUp,
    scrollToEnd,
  } = session;
  const terminalGround = useTerminalGround();
  const { inputVisible, messageBoxVisible, tools } = controls;
  const [covered, setCovered] = useState(0);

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
          tools.feedback !== null && <View style={styles.noticeRow}>{tools.feedback}</View>
        )}
        {tools.sheet}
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
          <TerminalObserverTerminalView
            session={session}
            controls={controls}
            props={props}
            covered={covered}
          />
          <View
            testID="terminal-overlay"
            pointerEvents="box-none"
            onLayout={({ nativeEvent }) => setCovered(nativeEvent.layout.height)}
            style={[
              styles.terminalOverlay,
              { backgroundColor: terminalGround ? colors.surfaceTerminal : colors.surfaceCanvas },
            ]}
          >
            {scrolledUp && <JumpToLatest label="Go to the end" onPress={scrollToEnd} />}
            <TerminalFoot session={session} controls={controls} props={props} />
            {messageBoxVisible && (
              <TerminalMessageBoxArea session={session} controls={controls} visible={visible} />
            )}
          </View>
        </View>
        {inputVisible && <TerminalKeyBarArea session={session} controls={controls} />}
      </View>
      {readingText && (
        <TerminalTextPanel text={screenText ?? ""} onClose={() => setScreenText(undefined)} />
      )}
    </View>
  );
}
