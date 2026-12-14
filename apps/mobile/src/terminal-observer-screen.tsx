// Terminal observer screen: notices, connection banner, alert rows, composer, and the reading text panel.
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { DevRelayTiming } from "./environment/relay-timing.tsx";
import { TerminalConnectionBanner } from "./terminal-connection-banner.tsx";
import { TerminalHistoryKeys } from "./terminal-history-keys.tsx";
import { terminalHistory } from "./terminal-history.ts";
import type { ObserverControls } from "./terminal-observer-controls.tsx";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import type { ObserverSession } from "./terminal-observer-session.ts";
import { terminalObserverStyles as styles } from "./terminal-observer-styles.ts";
import { TerminalObserverTerminalView } from "./terminal-observer-terminal-view.tsx";
import { TerminalOtherInput } from "./terminal-other-input.tsx";
import { TerminalSystemPaste } from "./terminal-system-paste.tsx";
import { TerminalToolsMenu } from "./terminal-tools-menu.tsx";
import { Button, Callout, ChatComposer, Divider } from "./ui/index.ts";

export function TerminalObserverScreen({
  session,
  controls,
  props,
}: {
  session: ObserverSession;
  controls: ObserverControls;
  props: TerminalObserverProps;
}) {
  const { headerHidden = false, tablet = false, hint, onRetry, onSpaces, replyUnconfirmed } = props;
  const visible = props.visible ?? true;
  const {
    clipboard,
    status,
    operation,
    draft,
    editDraft,
    pasteSelection,
    setPasteSelection,
    draftSelection: draftSelectionRef,
    historyRecall,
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
    identityMismatch,
    controlling,
    preferredGrid,
    control,
    changeInputGrowth,
    draftTarget,
    messageBox,
    endHandoff,
    directTyping,
    startPaste,
    sendDraft,
  } = session;
  const {
    bannerVisible,
    composerVisible,
    composerReadOnly,
    showUnsentDraftNotice,
    composerHeader,
    keyBar,
    sendDisabled,
    tools,
    notice,
    unavailable,
  } = controls;

  return (
    <View style={styles.observer}>
      {__DEV__ && props.environment.access && (
        <DevRelayTiming environmentId={props.environment.access.scope.environmentId} />
      )}
      <View
        style={styles.observer}
        accessibilityElementsHidden={readingText}
        importantForAccessibility={readingText ? "no-hide-descendants" : "auto"}
      >
        {headerHidden ? (
          // Landscape + keyboard hides the native bar while keeping "More" so screen text, history, and copy stay reachable.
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
            onSpaces={
              tablet
                ? undefined
                : onSpaces &&
                  (() => {
                    clipboard.current?.cancel();
                    onSpaces();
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
        <TerminalObserverTerminalView session={session} controls={controls} props={props} />
        {lost && <TerminalOtherInput holder={lost.holder} />}
        {composerVisible && (
          <TerminalHistoryKeys
            enabled={historyRecall.enabled && !composerReadOnly && !directTyping}
            onKey={historyRecall.step}
          >
            <ChatComposer
              testID="terminal-composer"
              value={draft}
              onChangeText={editDraft}
              selection={pasteSelection}
              onSelectionChange={({ nativeEvent }) => {
                draftSelectionRef.current = nativeEvent.selection;
                setPasteSelection(undefined);
              }}
              readOnly={composerReadOnly}
              {...(showUnsentDraftNotice && { statusLabel: "Unsent" })}
              placeholder={
                unavailable
                  ? "Terminal unavailable; draft will not be sent"
                  : identityMismatch
                    ? "Remote machine identity changed; draft will not be sent"
                    : sendDisabled
                      ? "Available once reconnected"
                      : controlling
                        ? "Message"
                        : "Message · sending takes control"
              }
              inputRef={messageBox}
              onFocus={endHandoff}
              // Hidden only while the switch back is on screen; a kept draft stays visible while disconnected.
              inputHidden={directTyping && keyBar !== undefined}
              // Line and expanded heights over one draft on phones (decision 0128 section 5): Return sends at line
              // height and inserts a newline when expanded. iPad keeps one shape: Return sends a single-line draft.
              // The answer-chip slot (`answers`) stays empty until chips ship (decision 0129 section 9).
              returnSends={!tablet || !draft.includes("\n")}
              expandable={!tablet}
              onInputGrowth={changeInputGrowth}
              allowEmptySend={!tablet}
              onSend={() => sendDraft()}
              {...(!tablet &&
                draft !== "" && {
                  sendOptions: [
                    {
                      label: "Insert without Enter",
                      detail: "Then type in terminal",
                      onPress: () => sendDraft(false),
                    },
                  ],
                })}
              {...(!tablet && {
                history: {
                  label: "History",
                  listLabel: "Recent sends to this pane",
                  load: () => terminalHistory.entries(draftTarget),
                  onChoose: editDraft,
                },
              })}
              onStop={() => undefined}
              busy={false}
              ready={
                !sendDisabled &&
                operation === undefined &&
                (controlling || (preferredGrid !== undefined && control !== undefined))
              }
              sending={!sendDisabled && (operation === "send" || operation === "take")}
              sendingLabel={operation === "take" ? "Taking control" : "Sending"}
              sendLabel={
                unavailable
                  ? "Send, terminal unavailable"
                  : identityMismatch
                    ? "Send, remote machine identity changed"
                    : sendDisabled
                      ? "Send, unavailable until connection is restored"
                      : "Send"
              }
              stopLabel="Stop"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              smartPunctuation={false}
              fadeColor={terminalColors.background}
              {...(!sendDisabled &&
                visible &&
                !readingText && {
                  leadingAction: <TerminalSystemPaste onStart={startPaste} />,
                })}
              {...(composerHeader !== undefined && { header: composerHeader })}
              {...(keyBar !== undefined && { footer: keyBar })}
            />
          </TerminalHistoryKeys>
        )}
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
