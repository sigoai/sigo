// When the phone claims a terminal's size: opening it, and raising the keyboard for it (ADR-0016).
import type { TerminalGrid } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { TerminalPaneStatus } from "./environment/connection-scope.ts";
import { fitsGrid, type ObserverControlState } from "./terminal-observer-surface.ts";

/** Longest wait for the first screen at this device's size; the screen then shows as it is. */
const FIT_TIMEOUT_MS = 1_000;

/** The claim that opening makes: `asked` once the terminal answered it, `shown` once its screen is on view. */
type Opening = "waiting" | "asked" | "shown";

/**
 * Claims the terminal's size when the person turns to it. Coming back to the foreground and reconnecting are not
 * attention, so an open terminal never takes the size back on its own.
 *
 * Returns whether the terminal has yet to show its first screen. Until then it can hold a screen of another device's
 * width, and showing that would make the text jump.
 */
export function useSizeClaim({
  watching,
  control,
  status,
  ptyGrid,
  observedGrid,
  typing,
  claimSize,
  onAnswered,
}: {
  /** The page is in the foreground and on top. */
  readonly watching: boolean;
  readonly control: ObserverControlState | undefined;
  readonly status: TerminalPaneStatus;
  /** The size that this device asks for. */
  readonly ptyGrid: TerminalGrid | undefined;
  readonly observedGrid: TerminalGrid | undefined;
  /** The system keyboard is up for the terminal itself. */
  readonly typing: boolean;
  readonly claimSize: () => Promise<boolean>;
  /** The claim is over: input entered meanwhile can go out. */
  readonly onAnswered: () => void;
}): boolean {
  const [opening, setOpening] = useState<Opening>("waiting");
  const claim = useEffectEvent(claimSize);
  const answer = useEffectEvent(onAnswered);

  const claimable = watching && control !== undefined && ptyGrid !== undefined;
  const claimOpening = opening === "waiting" && claimable;
  useEffect(() => {
    if (!claimOpening) return;
    let dropped = false;
    void claim().then((answered) => {
      if (!answered) return;
      answer();
      if (!dropped) setOpening("asked");
    });
    return () => {
      dropped = true;
    };
  }, [claimOpening]);

  // One claim for each time the keyboard rises. A stream that reconnects under a raised keyboard makes none.
  const typingClaimed = useRef(false);
  const claimTyping = typing && claimable && status === "observing";
  useEffect(() => {
    if (!typing) typingClaimed.current = false;
    if (!claimTyping || typingClaimed.current) return;
    typingClaimed.current = true;
    void claim().then((answered) => answered && answer());
  }, [typing, claimTyping]);

  const fitted =
    opening === "asked" &&
    status === "observing" &&
    (control?.owner !== "self" ||
      (ptyGrid !== undefined && observedGrid !== undefined && fitsGrid(observedGrid, ptyGrid)));
  if (fitted) setOpening("shown");
  const fitting = opening !== "shown" && status === "observing";
  useEffect(() => {
    if (!fitting) return;
    const timer = setTimeout(() => setOpening("shown"), FIT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [fitting]);
  return opening !== "shown";
}
