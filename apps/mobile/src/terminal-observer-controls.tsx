// Terminal observer controls: what the input area shows, draft notices, and the native More menu.
import { Text, View } from "react-native";

import { usePageHeader } from "./page-header/page-header-slot.tsx";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import type { ObserverSession } from "./terminal-observer-session.ts";
import { holderLabel } from "./terminal-other-input.tsx";
import { useTerminalTools } from "./terminal-tools-menu.tsx";
import { terminalToolId } from "./terminal-tools.ts";
import { Button, Tag } from "./ui/index.ts";

export function useObserverControls(props: TerminalObserverProps, session: ObserverSession) {
  const { link, place } = props;
  const {
    status,
    inputBlocked,
    connectionNotice,
    attaching,
    connectionInterrupted,
    identityMismatch,
    draft,
    rejectedDraft,
    sendDraft,
    lastFrameAt,
    control,
    controlling,
    preferredGrid,
    keysDuringReconnect,
    inputSurface,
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
  const unavailable = status === "unavailable";
  const bannerVisible = connectionNotice === "reconnecting" || connectionNotice === "warning";
  const showCenteredLoading = attaching && lastFrameAt === undefined && !connectionInterrupted;
  const loadingLabel = "Opening terminal...";
  // The key bar and its message box are there from the first moment, so nothing moves once the terminal connects or
  // drops. Once the terminal is gone for good only a draft that was never sent is left, to read and not to edit.
  const inputVisible = !unavailable && !identityMismatch;
  const keysDisabled =
    !keysDuringReconnect &&
    (status !== "observing" ||
      sendDisabled ||
      control === undefined ||
      (!controlling && preferredGrid === undefined));
  const draftLeft = !inputVisible && draft !== "";
  const messageBoxVisible = draftLeft || (inputVisible && inputSurface.messageBoxOpen);
  const showUnsentDraftNotice = connectionNotice === "warning" && draft !== "";
  const draftNotice = showUnsentDraftNotice ? (
    <View testID="terminal-draft-notice" className="px-1">
      <Text className="text-label text-fg-muted">
        {status === "unavailable"
          ? "Draft kept here. This terminal is no longer available—return to Computers to reopen it and check the screen. The draft will not be replayed automatically."
          : identityMismatch
            ? "Draft kept here. This remote machine's identity changed—return to Computers to check the target before continuing. The draft will not be replayed automatically."
            : "Draft kept. After reconnecting, check the latest frame before sending. Keys that were not delivered are not replayed automatically."}
      </Text>
    </View>
  ) : undefined;
  // Reply rejected (SIGO-300): guaranteed not written to the terminal; keep the draft and allow Retry.
  const retryNotice =
    !draftNotice && rejectedDraft && draft !== "" ? (
      <View testID="terminal-draft-rejected" className="gap-1 px-1">
        <View className="flex-row items-center justify-between gap-2">
          <Tag tone="warning">Unsent</Tag>
          {status === "observing" && (
            <Button
              size="regular"
              variant="secondary"
              onPress={() => sendDraft(rejectedDraft.enter)}
            >
              Retry
            </Button>
          )}
        </View>
        <Text className="text-label text-fg-muted">
          Control moved to another device while sending, so the reply was not written to the
          terminal. Draft kept—check the screen and tap Retry.
        </Text>
      </View>
    ) : undefined;
  const messageBoxHeader = draftNotice ?? retryNotice;

  const tools = useTerminalTools({
    address: link.reference.terminalId,
    coreId: link.reference.coreId,
    href: link.href,
    terminalId: terminalToolId(link.reference, props.environmentState?.projection),
    folder: place?.folder,
    computer: place?.computer,
    viewSwitch: unavailable || identityMismatch ? undefined : props.viewSwitch,
    destinations: props.destinations,
    onReadScreen: canRead ? () => void readScreen() : undefined,
    history:
      status === "observing" && (!displayedFlow || observerFrame?.historyTruncated === true)
        ? { on: scrollHistory, toggle: () => setScrollHistory((current) => !current) }
        : undefined,
  });
  const notice =
    !failed && otherInput ? (
      <Tag tone="neutral">{`${holderLabel(otherInput.holder)} just typed`}</Tag>
    ) : undefined;
  const nativeBar = props.pageHeader && {
    ...props.pageHeader,
    right: [tools.barItem],
  };
  usePageHeader(nativeBar);

  return {
    sendDisabled,
    unavailable,
    bannerVisible,
    showCenteredLoading,
    loadingLabel,
    inputVisible,
    keysDisabled,
    messageBoxVisible,
    messageBoxReadOnly: draftLeft,
    showUnsentDraftNotice,
    messageBoxHeader,
    tools,
    notice,
    nativeBar,
  };
}

export type ObserverControls = ReturnType<typeof useObserverControls>;
