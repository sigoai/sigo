// Stand-ins for what Sigo puts over a terminal: the words and the button, without the look and its native modules.
import { createElement, type ComponentProps } from "react";

import type { TerminalNote as Note } from "../ui/patterns/terminal-foot/TerminalNote.tsx";

export function TerminalNote({ title, text, busy, action, testID }: ComponentProps<typeof Note>) {
  return createElement(
    "View",
    { testID, accessibilityState: { busy: busy === true } },
    createElement("Text", null, title),
    createElement("Text", { testID: `${testID}-text` }, text),
    action &&
      createElement(
        "Pressable",
        { testID: `${testID}-button`, onPress: action.onPress },
        createElement("Text", null, action.label),
      ),
  );
}

export const TerminalBones = "TerminalBones";
export const JumpToLatest = "JumpToLatest";

export { READING_COLUMN } from "../ui/foundation/readingColumn.ts";
