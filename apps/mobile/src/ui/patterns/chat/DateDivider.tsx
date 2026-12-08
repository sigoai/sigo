// Date divider: centered small text line inserted before the message marked as a thread boundary.
import { Text } from "react-native";

import type { ChatTimeMark } from "./chatTypes.ts";
import { dateDividerLabel } from "./dateDividerLabel.ts";

export function DateDivider({ mark, now }: { readonly mark: ChatTimeMark; readonly now: number }) {
  return (
    <Text testID="chat-date-divider" className="text-center text-label text-fg-subtle">
      {dateDividerLabel({ iso: mark.iso, withDay: mark.withDay, now })}
    </Text>
  );
}
