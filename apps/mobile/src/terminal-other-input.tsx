import type { ControlHolder } from "@sigo/terminals/contract";
import { useEffect } from "react";
import { AccessibilityInfo } from "react-native";

import { TerminalNote } from "./ui/index.ts";

/**
 * Someone types in this terminal somewhere else, so its lines have the width of that window (IOSTerminal
 * `otherDevice`). What is written here stays; sending it, or `Fit to phone`, brings the terminal back to this size.
 * It goes 10 s after the last key.
 */
export function TerminalOtherInput({
  holder,
  computer,
  onFit,
}: {
  readonly holder: ControlHolder | undefined;
  /** The computer the terminal runs on; it may be the one that types. */
  readonly computer: string | undefined;
  readonly onFit: () => void;
}) {
  const who =
    holder?.kind === "computer" ? (computer ?? "The computer") : holder?.name || "Another device";
  useEffect(() => AccessibilityInfo.announceForAccessibility(`${who} is typing here`), [who]);
  return (
    <TerminalNote
      testID="terminal-other-input"
      title={`${who} is typing here`}
      text="The lines are as wide as its window. Your message brings them back to this size."
      action={{ label: "Fit to phone", onPress: onFit }}
    />
  );
}
