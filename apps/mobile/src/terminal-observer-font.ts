// Terminal observer font pinch: preview a size on the viewer, then commit it to the device-local store.
import { useRef, useState } from "react";
import { usePinchGesture } from "react-native-gesture-handler";

import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  terminalFontSizeStore,
} from "./storage/preferences-storage.ts";

/** Preview size declared before the observer model reads it; the gesture commits it on release. */
export function useFontPreviewSize() {
  const [previewFontSize, setPreviewFontSize] = useState<number>();
  return { previewFontSize, setPreviewFontSize };
}

export function useTerminalFontGesture(
  enabled: boolean,
  setPreviewFontSize: (value: number | undefined) => void,
) {
  const pinch = useRef<{ start: number; current: number }>(undefined);
  return usePinchGesture({
    enabled,
    runOnJS: true,
    onActivate: () => {
      const start = terminalFontSizeStore.getState();
      pinch.current = { start, current: start };
      setPreviewFontSize(start);
    },
    onUpdate: ({ scale }) => {
      const gesture = pinch.current;
      if (!gesture) return;
      gesture.current = Math.min(
        MAX_TERMINAL_FONT_SIZE,
        Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(gesture.start * scale)),
      );
      setPreviewFontSize(gesture.current);
    },
    onFinalize: ({ canceled }) => {
      const gesture = pinch.current;
      pinch.current = undefined;
      setPreviewFontSize(undefined);
      if (gesture && !canceled && gesture.start !== gesture.current) {
        terminalFontSizeStore.setState(gesture.current);
      }
    },
  });
}
