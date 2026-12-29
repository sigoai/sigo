// An answer from the menu of a held row leaves five seconds later, so a wrong tap can be taken back (rule A12, board
// PhoneTerminals `answered`).
import { useEffect, useEffectEvent, useRef } from "react";
import { AppState, Platform, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useElevations } from "../platform/theme/elevation.ts";
import { Button } from "../ui/index.ts";

export const UNDO_MS = 5000;
/** The system's tab bar lies over the page on iOS; Android lays the page out above it. */
const TAB_BAR = 62;

export function HeldAnswer({
  answer,
  title,
  onSend,
  onUndo,
}: {
  /** The words of the option. */
  readonly answer: string;
  readonly title: string;
  /** `gone`: this notice has left the page, so nothing on it may change any more. */
  readonly onSend: (gone: boolean) => void;
  readonly onUndo: () => void;
}) {
  const { bottom } = useSafeAreaInsets();
  const { overlay } = useElevations();
  const settled = useRef(false);
  const send = useEffectEvent((gone: boolean) => {
    if (settled.current) return;
    settled.current = true;
    onSend(gone);
  });
  useEffect(() => {
    const timer = setTimeout(() => send(false), UNDO_MS);
    // In the background the system may end the app before the five seconds are over.
    const app = AppState.addEventListener("change", (state) => {
      if (state === "background") send(false);
    });
    return () => {
      clearTimeout(timer);
      app.remove();
      // Whoever goes on, or answers another one, has not taken it back.
      send(true);
    };
  }, []);
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0 items-center px-[16px]"
      style={{ bottom: Platform.OS === "ios" ? bottom + TAB_BAR : 12 }}
    >
      <View
        testID="quick-reply-held"
        accessibilityLiveRegion="polite"
        className="w-full max-w-[600px] flex-row items-center gap-[12px] rounded-[26px] bg-surface-modal py-[10px] pl-[18px] pr-[10px]"
        style={{ boxShadow: overlay }}
      >
        <View className="min-w-0 flex-1">
          <Text className="text-body font-medium text-fg">{`Answered “${answer}”`}</Text>
          <Text numberOfLines={1} className="text-label text-fg-muted">
            {title}
          </Text>
        </View>
        <Button
          variant="secondary"
          testID="quick-reply-undo"
          onPress={() => {
            settled.current = true;
            onUndo();
          }}
        >
          Undo
        </Button>
      </View>
    </View>
  );
}
