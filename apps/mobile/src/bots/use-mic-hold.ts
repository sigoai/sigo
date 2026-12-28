import { useRef } from "react";
import type { GestureResponderEvent } from "react-native";

import type { useVoiceDictation } from "../dictation/voice-dictation.ts";

/** Holding the microphone records, and dragging away from it cancels. */
export function useMicHold(voice: ReturnType<typeof useVoiceDictation>) {
  const dragOriginY = useRef<number | null>(null);
  return {
    onMicPressIn: (event: GestureResponderEvent) => {
      dragOriginY.current = event.nativeEvent.pageY;
      void voice.pressIn();
    },
    onMicMove: (event: GestureResponderEvent) => {
      if (dragOriginY.current === null) return;
      voice.moveDragY(event.nativeEvent.pageY - dragOriginY.current);
    },
    onMicPressOut: () => {
      dragOriginY.current = null;
      void voice.release();
    },
  };
}
