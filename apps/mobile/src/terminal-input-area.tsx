// Bottom of the terminal page (IOSTerminal board, decision 0200): the message box when it is open, the key bar, and the
// arrow pad over the page. The same on phone and iPad.
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import Animated, { FadeIn, LayoutAnimationConfig } from "react-native-reanimated";

import { mergeDictatedDraft, useVoiceDictation } from "./dictation/voice-dictation.ts";
import { useAttachPicture } from "./terminal-attach-picture.ts";
import { TerminalHistoryKeys } from "./terminal-history-keys.tsx";
import type { ObserverControls } from "./terminal-observer-controls.tsx";
import type { ObserverSession } from "./terminal-observer-session.ts";
import { TerminalSystemPaste } from "./terminal-system-paste.tsx";
import { motionDurations } from "./ui/foundation/motionTokens.ts";
import { TerminalArrowPad, TerminalKeyBar, TerminalMessageBox } from "./ui/index.ts";

const KEY_BAR_HEIGHT = 48;
/** Space under the key bar; the page around it keeps clear of the home indicator and the keyboard. */
const KEY_BAR_BOTTOM = 6;
const FADE_IN = FadeIn.duration(motionDurations.terminalInput);

/** The message box card. It lies over the end of the terminal, so nothing moves or resizes when it opens. */
export function TerminalMessageBoxArea({
  session,
  controls,
  visible,
}: {
  session: ObserverSession;
  controls: ObserverControls;
  visible: boolean;
}) {
  const { draft, editDraft, historyRecall, inputSurface, operation, control } = session;
  const { controlling, preferredGrid, identityMismatch, readingText } = session;
  const { draftSelection: draftSelectionRef } = session;
  const { messageBoxReadOnly, sendDisabled, unavailable, showUnsentDraftNotice } = controls;
  const dictation = useVoiceDictation({
    onTranscript: (text) => editDraft(mergeDictatedDraft(draft, text)),
  });
  const recording = dictation.phase === "recording";
  const attach = useAttachPicture({
    addPicture: session.addPicture,
    onNotice: session.setPasteNotice,
  });
  /** Send pressed while dictating: the recording ends first, and its last words go with the draft. */
  const sendAfterDictation = useRef<boolean>(undefined);
  function send(enter: boolean) {
    if (!recording) {
      session.sendDraft(enter);
      return;
    }
    sendAfterDictation.current = enter;
    void dictation.release();
  }
  const dictationEnded = useEffectEvent(() => {
    const enter = sendAfterDictation.current;
    sendAfterDictation.current = undefined;
    if (enter !== undefined) session.sendDraft(enter);
  });
  useEffect(() => {
    if (!recording) dictationEnded();
  }, [recording]);

  const header =
    controls.messageBoxHeader ??
    (dictation.notice !== null ? (
      <Text
        accessibilityRole="alert"
        testID="terminal-dictation-notice"
        className="text-label text-fg-muted"
      >
        {dictation.notice}
      </Text>
    ) : undefined);

  return (
    <LayoutAnimationConfig skipEntering>
      <Animated.View
        entering={FADE_IN}
        className="w-full max-w-[576px] self-center px-[8px] pb-[6px] pt-[2px]"
      >
        <TerminalHistoryKeys
          enabled={historyRecall.enabled && !messageBoxReadOnly && !recording}
          onKey={historyRecall.step}
        >
          <TerminalMessageBox
            value={recording ? mergeDictatedDraft(draft, dictation.partial) : draft}
            onChangeText={editDraft}
            selection={session.pasteSelection}
            onSelectionChange={({ nativeEvent }) => {
              draftSelectionRef.current = nativeEvent.selection;
              session.setPasteSelection(undefined);
            }}
            readOnly={messageBoxReadOnly}
            {...(showUnsentDraftNotice && { statusLabel: "Unsent" })}
            placeholder={
              unavailable
                ? "Terminal unavailable; draft will not be sent"
                : identityMismatch
                  ? "Remote machine identity changed; draft will not be sent"
                  : "Message or command"
            }
            inputRef={inputSurface.messageBox}
            {...(header !== undefined && { header })}
            {...(visible &&
              !readingText && { paste: <TerminalSystemPaste onStart={session.startPaste} /> })}
            onAttach={(source) => void attach(source)}
            pictures={session.pictures}
            onRemovePicture={session.removePicture}
            dictation={
              dictation.available
                ? {
                    state: dictation.listening ? "listening" : recording ? "preparing" : "idle",
                    ...(dictation.download && { download: dictation.download }),
                    onToggle: () => void (recording ? dictation.release() : dictation.pressIn()),
                  }
                : undefined
            }
            onSend={send}
            ready={
              !sendDisabled &&
              operation === undefined &&
              (controlling || (preferredGrid !== undefined && control !== undefined))
            }
            sending={!sendDisabled && (operation === "send" || operation === "take")}
            sendLabel={
              sendDisabled
                ? "Send, unavailable until connection is restored"
                : operation === "take"
                  ? "Taking control"
                  : operation === "send"
                    ? "Sending"
                    : "Send"
            }
          />
        </TerminalHistoryKeys>
      </Animated.View>
    </LayoutAnimationConfig>
  );
}

/** The key bar and, while open, the arrow pad laid over the whole page. */
export function TerminalKeyBarArea({
  session,
  controls,
}: {
  session: ObserverSession;
  controls: ObserverControls;
}): ReactNode {
  const { inputSurface, modifierKeys } = session;
  const { keyboardUp, messageBoxOpen } = inputSurface;
  const [barLeft, setBarLeft] = useState(0);
  const [arrowsAt, setArrowsAt] = useState<number>();
  const arrowsOpen = arrowsAt !== undefined && !controls.keysDisabled;

  return (
    <>
      <View className="px-[12px] pt-[8px]" style={{ paddingBottom: KEY_BAR_BOTTOM }}>
        <View
          className="w-full max-w-[568px] self-center"
          onLayout={({ nativeEvent }) => setBarLeft(nativeEvent.layout.x)}
        >
          <TerminalKeyBar
            disabled={controls.keysDisabled}
            modifiers={modifierKeys.modifiers}
            onKey={modifierKeys.pressKey}
            pages={session.enabledKeyBarPages}
            arrowsOpen={arrowsOpen}
            onArrows={(centerX) => setArrowsAt(barLeft + centerX)}
            // The system keyboard has Return, and Send in an empty message box presses Enter.
            enter={!keyboardUp && !messageBoxOpen}
            keyboardUp={keyboardUp}
            onToggleKeyboard={inputSurface.toggleKeyboard}
            messageBoxOpen={messageBoxOpen}
            onToggleMessageBox={inputSurface.toggleMessageBox}
          />
        </View>
      </View>
      {arrowsOpen && (
        <TerminalArrowPad
          anchorX={arrowsAt}
          bottom={KEY_BAR_BOTTOM + KEY_BAR_HEIGHT}
          onArrow={modifierKeys.pressArrow}
          onClose={() => setArrowsAt(undefined)}
        />
      )}
    </>
  );
}
