import { requireNativeView } from "expo";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import { z } from "zod";

import type { HistoryDirection } from "./terminal-history.ts";

const historyKeyEvent = z.object({ direction: z.enum(["previous", "next"]) });

// `modules/history-keys`: wraps the message box and reports hardware Up/Down while `enabled` (SIGO-716).
const NativeHistoryKeys =
  Platform.OS === "ios" || Platform.OS === "android"
    ? requireNativeView<{
        enabled: boolean;
        onHistoryKey(event: { nativeEvent: unknown }): void;
        children: ReactNode;
      }>("SigoHistoryKeys")
    : undefined;

/** Hardware keyboard Up/Down recall around the message box; the wrapper stays mounted so the input keeps focus. */
export function TerminalHistoryKeys({
  enabled,
  onKey,
  children,
}: {
  enabled: boolean;
  onKey: (direction: HistoryDirection) => void;
  children: ReactNode;
}) {
  if (!NativeHistoryKeys) return children;
  return (
    <NativeHistoryKeys
      enabled={enabled}
      onHistoryKey={({ nativeEvent }) => {
        const event = historyKeyEvent.safeParse(nativeEvent);
        if (event.success) onKey(event.data.direction);
      }}
    >
      {children}
    </NativeHistoryKeys>
  );
}
