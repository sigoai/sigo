// Terminal observer controls: composer visibility, draft notices, phone key bar, and the native More menu.
import { Text, View } from "react-native";

import { usePageHeader } from "./page-header/page-header-slot.tsx";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import type { ObserverSession } from "./terminal-observer-session.ts";
import { holderLabel } from "./terminal-other-input.tsx";
import { useTerminalTools } from "./terminal-tools-menu.tsx";
import { terminalToolId } from "./terminal-tools.ts";
import { Button, Tag, TerminalKeyBar } from "./ui/index.ts";

export function useObserverControls(props: TerminalObserverProps, session: ObserverSession) {
  const { link, place, tablet = false } = props;
  const {
    status,
    inputBlocked,
    connectionNotice,
    attaching,
    connectionInterrupted,
    reconnectingWithFrame,
    connectionIssue,
    identityMismatch,
    draft,
    draftRetry,
    sendDraft,
    lastFrameAt,
    terminalModes,
    enabledKeyBarPages,
    sendPanelKeys,
    control,
    controlling,
    preferredGrid,
    keysDuringReconnect,
    inputWay,
    switchInputWay,
    readScreen,
    failed,
    otherInput,
    canRead,
    displayedFlow,
    observerFrame,
    scrollHistory,
    setScrollHistory,
  } = session;

  const sendDisabled = inputBlocked;
  // Editable composer shows only while observing or during recoverable disconnects/reconnection; never show an
  // editable input when the terminal is unavailable or remote identity mismatches. Keep any existing draft
  // read-only and note it will not replay; hide the composer completely when no draft exists in those states.
  const unavailable = status === "unavailable";
  const bannerVisible = connectionNotice === "reconnecting" || connectionNotice === "warning";
  const showCenteredLoading = attaching && lastFrameAt === undefined && !connectionInterrupted;
  const loadingLabel = "Opening terminal...";
  const composerVisible =
    (!unavailable &&
      !identityMismatch &&
      (status === "observing" || reconnectingWithFrame || Boolean(connectionIssue?.blocking))) ||
    draft !== "";
  const composerReadOnly = (unavailable || identityMismatch) && draft !== "";
  const showUnsentDraftNotice = connectionNotice === "warning" && draft !== "";
  const draftNotice = showUnsentDraftNotice ? (
    <View testID="terminal-draft-notice" className="px-1">
      <Text className="text-label text-fg-muted">
        {status === "unavailable"
          ? "Draft kept here. This terminal is no longer available—return to Spaces to reopen it and check the screen. The draft will not be replayed automatically."
          : identityMismatch
            ? "Draft kept here. This remote machine's identity changed—return to Spaces to check the target before continuing. The draft will not be replayed automatically."
            : "Draft kept. After reconnecting, check the latest frame before sending. Keys that were not delivered are not replayed automatically."}
      </Text>
    </View>
  ) : undefined;
  // Reply rejected (SIGO-300): guaranteed not written to terminal; keep draft and allow Retry. An insert whose
  // outcome is unknown keeps the draft too, and its Retry inserts again without Enter.
  const rejected = draftRetry?.outcome === "rejected";
  const retryNotice =
    !draftNotice && draftRetry && draft !== "" ? (
      <View
        testID={rejected ? "terminal-draft-rejected" : "terminal-draft-unconfirmed"}
        className="gap-1 px-1"
      >
        <View className="flex-row items-center justify-between gap-2">
          <Tag tone="warning">{rejected ? "Unsent" : "Unconfirmed"}</Tag>
          {status === "observing" && (
            <Button
              size="regular"
              variant="secondary"
              onPress={() => sendDraft(draftRetry.submission.enter)}
            >
              Retry
            </Button>
          )}
        </View>
        <Text className="text-label text-fg-muted">
          {rejected
            ? "Control moved to another device while sending, so the reply was not written to the terminal. Draft kept—check the screen and tap Retry."
            : "Could not confirm whether the text was inserted. Draft kept—check the terminal, then tap Retry to insert it again without Enter."}
        </Text>
      </View>
    ) : undefined;
  // Phone bottom row (decision 0129 section 4): the input switch and the key bar, shown with the keyboard up or down.
  const keyBar =
    !tablet && ((status === "observing" && !sendDisabled) || keysDuringReconnect) ? (
      <TerminalKeyBar
        disabled={
          !keysDuringReconnect &&
          (control === undefined || (!controlling && preferredGrid === undefined))
        }
        modes={terminalModes}
        pages={enabledKeyBarPages}
        onKeys={sendPanelKeys}
        inputSwitch={{ way: inputWay, onPress: switchInputWay }}
      />
    ) : undefined;
  const composerHeader = draftNotice ?? retryNotice;

  const tools = useTerminalTools({
    address: link.reference.address,
    coreId: link.reference.coreId,
    href: link.href,
    terminalId: terminalToolId(link.reference, props.environmentState?.projection),
    folder: place?.folder,
    computer: place?.computer,
    canRead,
    canToggleHistory:
      status === "observing" && (!displayedFlow || observerFrame?.historyTruncated === true),
    historyOn: scrollHistory,
    onReadScreen: () => void readScreen(),
    onToggleHistory: () => setScrollHistory((current) => !current),
  });
  const notice =
    !failed && otherInput ? (
      <Tag tone="neutral">{`${holderLabel(otherInput.holder)} just typed`}</Tag>
    ) : undefined;
  // Native bar (phone stack and iPad detail column): title, view switch, and `More` (design decision 0126).
  const nativeBar =
    props.pageHeader === undefined
      ? undefined
      : {
          ...props.pageHeader,
          right: [
            {
              kind: "button" as const,
              icon: "ellipsis-horizontal" as const,
              accessibilityLabel: "More",
              testID: `${tools.testID}-button`,
              onPress: tools.open,
            },
          ],
        };
  usePageHeader(nativeBar);

  return {
    sendDisabled,
    unavailable,
    bannerVisible,
    showCenteredLoading,
    loadingLabel,
    composerVisible,
    composerReadOnly,
    showUnsentDraftNotice,
    draftNotice,
    retryNotice,
    keyBar,
    composerHeader,
    tools,
    notice,
    nativeBar,
  };
}

export type ObserverControls = ReturnType<typeof useObserverControls>;
