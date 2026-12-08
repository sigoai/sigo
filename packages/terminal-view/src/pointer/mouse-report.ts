// Program-requested mouse reporting (DECSET 9 / 1000 / 1002 / 1003): locally we only decide whether to report (based on model mode bits),
// while bytes are encoded by the host in 1006 / 1015 / 1005 / X10 (SIGO-186). Button codes follow xterm: left 0, middle 1, right 2,
// motion with no button 3, wheel 64/65. Shift is reserved for local selection (holding Shift bypasses reporting).
import type { TerminalModel } from "../model.ts";

export type MouseTracking = "off" | "x10" | "press" | "drag" | "any";

export interface MouseModes {
  readonly tracking: MouseTracking;
  readonly encoding: "x10" | "utf8" | "sgr" | "urxvt";
}

export function mouseModes(terminal: TerminalModel): MouseModes {
  const tracking: MouseTracking = terminal.getMode(1003)
    ? "any"
    : terminal.getMode(1002)
      ? "drag"
      : terminal.getMode(1000)
        ? "press"
        : terminal.getMode(9)
          ? "x10"
          : "off";
  const encoding = terminal.getMode(1006)
    ? "sgr"
    : terminal.getMode(1015)
      ? "urxvt"
      : terminal.getMode(1005)
        ? "utf8"
        : "x10";
  return { tracking, encoding };
}

export interface MouseReport {
  readonly action: "press" | "release" | "move";
  /** 0 left, 1 middle, 2 right, 64 wheel up, 65 wheel down; held button during motion, or 3 if none. */
  readonly button: number;
  /** Viewport column and row, 0-based. */
  readonly col: number;
  readonly row: number;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
}

/** Whether the current reporting mode reports this event kind (press / release / move; `button` 3 means no button pressed on move). */
export function reportsMouse(
  { tracking }: MouseModes,
  action: MouseReport["action"],
  button: number,
): boolean {
  if (tracking === "off") return false;
  if (action === "move" && tracking !== "any" && !(tracking === "drag" && button !== 3))
    return false;
  return tracking !== "x10" || action === "press";
}
