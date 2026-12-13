// Isolated Ghostty launch and HID key sequences used by the terminal comparison suite.
import { sh } from "./process.ts";

function ghosttyPids(): Set<number> {
  try {
    const out = sh("pgrep", ["-x", "ghostty"]);
    return new Set(
      out
        .split("\n")
        .map((line) => Number(line.trim()))
        .filter((n) => Number.isInteger(n) && n > 0),
    );
  } catch {
    // pgrep exits 1 when no Ghostty process is running; treat as an empty set.
    return new Set();
  }
}

export async function launchIsolatedGhostty(attachScript: string): Promise<number> {
  const before = ghosttyPids();
  sh("open", [
    "-na",
    "/Applications/Ghostty.app",
    "--args",
    "--config-default-files=false",
    "--font-size=14",
    "--cursor-style-blink=false",
    "--background-opacity=1",
    "--window-save-state=never",
    "--confirm-close-surface=false",
    "-e",
    "/bin/sh",
    attachScript,
  ]);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    for (const pid of ghosttyPids()) {
      if (!before.has(pid)) {
        await new Promise((r) => setTimeout(r, 1200));
        return pid;
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("启动独立 Ghostty 实例超时");
}

function sendGhosttySequence(gpid: number, steps: readonly string[]): void {
  // Use already-authorized CGEvent directly (postEvents: true) to avoid triggering extra Automation prompts from AppleScript System Events.
  const swift = `
import AppKit
import CoreGraphics
import Foundation

let pid = pid_t(CommandLine.arguments[1])!
guard let app = NSRunningApplication(processIdentifier: pid) else { exit(1) }
app.activate()
Thread.sleep(forTimeInterval: 0.35)

let asciiMap: [Character: (CGKeyCode, Bool)] = [
  "a": (0, false), "b": (11, false), "c": (8, false), "d": (2, false), "e": (14, false),
  "f": (3, false), "g": (5, false), "h": (4, false), "i": (34, false), "j": (38, false),
  "k": (40, false), "l": (37, false), "m": (46, false), "n": (45, false), "o": (31, false),
  "p": (35, false), "q": (12, false), "r": (15, false), "s": (1, false), "t": (17, false),
  "u": (32, false), "v": (9, false), "w": (13, false), "x": (7, false), "y": (16, false),
  "z": (6, false),
  "A": (0, true), "B": (11, true), "C": (8, true), "D": (2, true), "E": (14, true),
  "F": (3, true), "G": (5, true), "H": (4, true), "I": (34, true), "J": (38, true),
  "K": (40, true), "L": (37, true), "M": (46, true), "N": (45, true), "O": (31, true),
  "P": (35, true), "Q": (12, true), "R": (15, true), "S": (1, true), "T": (17, true),
  "U": (32, true), "V": (9, true), "W": (13, true), "X": (7, true), "Y": (16, true),
  "Z": (6, true),
  "0": (29, false), "1": (18, false), "2": (19, false), "3": (20, false), "4": (21, false),
  "5": (23, false), "6": (22, false), "7": (26, false), "8": (28, false), "9": (25, false),
  " ": (49, false), "-": (27, false), "_": (27, true), ".": (47, false), "/": (44, false),
]

func press(_ code: CGKeyCode, flags: CGEventFlags = []) {
  let src = CGEventSource(stateID: .hidSystemState)
  let d = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true)
  let u = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false)
  // Explicitly clear unused modifier flags so Shift/Cmd state does not leak into subsequent keystrokes.
  d?.flags = flags
  u?.flags = flags
  d?.post(tap: .cghidEventTap)
  u?.post(tap: .cghidEventTap)
}

for step in CommandLine.arguments.dropFirst(2) {
  if step == "@split-down" {
    press(2, flags: [.maskCommand, .maskShift])
    Thread.sleep(forTimeInterval: 0.45)
  } else if step == "@split-right" {
    press(2, flags: [.maskCommand])
    Thread.sleep(forTimeInterval: 0.4)
  } else if step == "@goto-up" {
    press(126, flags: [.maskCommand, .maskAlternate])
    Thread.sleep(forTimeInterval: 0.35)
  } else if step == "@goto-down" {
    press(125, flags: [.maskCommand, .maskAlternate])
    Thread.sleep(forTimeInterval: 0.35)
  } else if step.hasPrefix("@cmd:") {
    let text = String(step.dropFirst(5))
    for ch in text {
      if let (code, shift) = asciiMap[ch] {
        press(code, flags: shift ? [.maskShift] : [])
        Thread.sleep(forTimeInterval: 0.005)
      }
    }
    press(36)
    Thread.sleep(forTimeInterval: 0.45)
  }
}
`;
  sh("swift", ["-e", swift, String(gpid), ...steps]);
}

export async function setupGhosttyFiveSplits(
  gpid: number,
  attachMainScript: string,
  attachFloodScripts: readonly string[],
): Promise<void> {
  const steps: string[] = [
    "@split-down",
    `@cmd:sh ${attachMainScript}`,
    "@goto-up",
    `@cmd:sh ${attachFloodScripts[0] ?? ""}`,
    "@split-right",
    `@cmd:sh ${attachFloodScripts[1] ?? ""}`,
    "@split-right",
    `@cmd:sh ${attachFloodScripts[2] ?? ""}`,
    "@split-right",
    `@cmd:sh ${attachFloodScripts[3] ?? ""}`,
    "@goto-down",
    "@cmd:clear",
    "@cmd:",
    "@cmd:",
    "@cmd:",
  ];
  sendGhosttySequence(gpid, steps);
  await new Promise((r) => setTimeout(r, 600));
}
