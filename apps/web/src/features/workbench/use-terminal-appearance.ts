// Appearance effects for a terminal observation pane: update renderer font/size in place, swap card surface on focus, reconnect on palette change,
// and report the pane's colors to core on scheme or theme change (one effect per source).
import type { RefObject } from "react";
import { useEffect, useEffectEvent } from "react";

import type { ResolvedTheme } from "../settings/appearance.ts";
import type { TerminalLook } from "../settings/terminal-appearance.ts";
import { cardSurface, type ViewerConnection } from "./terminal-session-types.ts";
import type { TerminalSession } from "./terminal-session.ts";

export interface TerminalAppearanceOptions {
  session: RefObject<TerminalSession | null>;
  connection: RefObject<ViewerConnection | null>;
  viewport: RefObject<HTMLDivElement | null>;
  visible: boolean;
  fontSize: number;
  fontFamily: string;
  cardFocused: boolean | undefined;
  cardSolo?: boolean | undefined;
  look: TerminalLook;
  theme: ResolvedTheme;
  retry: () => void;
}

export function useTerminalAppearance(options: TerminalAppearanceOptions): void {
  const {
    session,
    connection,
    viewport,
    visible,
    fontSize,
    fontFamily,
    cardFocused,
    cardSolo,
    look,
    theme,
    retry,
  } = options;

  // Update font family and size directly on the renderer. When not holding control, scale locally without sending a resize so the computer's PTY stays unchanged.
  const applyFont = useEffectEvent(() => session.current?.applyFont());
  useEffect(() => {
    applyFont();
  }, [fontSize, fontFamily, visible]);

  // When focus moves between panes, update only the terminal default background on the renderer without recreating or clearing.
  const applyCardSurface = useEffectEvent(() => {
    const container = viewport.current;
    const terminal = connection.current?.terminal;
    const surface = cardSurface(container);
    if (!visible || !container || !terminal || !surface) return;
    terminal.setSurface(surface);
    container.style.setProperty("--surface-terminal", surface);
  });
  useEffect(() => {
    applyCardSurface();
  }, [cardFocused, cardSolo, visible]);

  // Terminal palette follows appearance preferences and theme: reconnect for a fresh snapshot and repaint
  // (recoloring in place resets terminal state and clears the screen).
  // Also reconnect while holding control: the remounted pane gains attention and takes control at local dimensions (ADR-0016).
  // Skip reconnecting while taking control or with queued input so that input is not lost; apply on the next color change or open.
  const repaintForLook = useEffectEvent(() => {
    const viewer = connection.current;
    if (visible && viewer?.terminal && viewer.look !== look) retry();
  });
  useEffect(() => {
    repaintForLook();
  }, [look, visible]);

  // Core answers programs' color queries (OSC 10/11/12) from reported colors and tells programs that asked to hear of changes (997):
  // report them on every scheme or theme change, also when the reconnect above is skipped.
  const reportColors = useEffectEvent(() => connection.current?.localVt?.colorsChanged());
  useEffect(() => {
    reportColors();
  }, [look, theme]);
}
