import type { ControlHolder } from "@sigo/terminals/contract";

import type {
  GuardedPasteOptions,
  GuardedPasteResult,
  TerminalControlSnapshot,
} from "../workbench/terminal-session-types.ts";

// Pure guarded-paste encoding, conflict detection, and path helpers for sending files/selections to a terminal
// over the terminal data channel (ADR-0028, Decision 0012, Decision 0045, Decision 0081, SIGO-431).
// NEVER uses `terminal.send` and NEVER appends CR/LF (Enter).

const encoder = new TextEncoder();
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

export interface TerminalSendTarget {
  readonly title: string;
  getControlSnapshot(): TerminalControlSnapshot;
  guardedPaste(text: string, options?: GuardedPasteOptions): Promise<GuardedPasteResult>;
}

export type SendToTerminalOutcome =
  | { readonly status: "sent"; readonly text: string }
  | {
      readonly status: "aborted";
      readonly reason: "taken_over" | "unavailable" | "empty" | "too_large";
      readonly holderName?: string | undefined;
    }
  | { readonly status: "unknown" };

/**
 * Strip CR, LF, NUL, and all ASCII control characters (and any forged bracketed-paste end marker)
 * so single-line path/selection inserts can NEVER trigger Enter or inject terminal escapes.
 */
export function sanitizeSingleLinePasteText(raw: string): string {
  let cleaned = raw.replaceAll(PASTE_END, "");
  let result = "";
  for (let i = 0; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      result += cleaned[i];
    }
  }
  cleaned = result;
  return cleaned;
}

/** Encode sanitized single-line text into UTF-8 bytes, wrapping with DEC 2004 brackets iff enabled on the target VT. */
export function encodeGuardedPasteBytes(raw: string, bracketed: boolean): Uint8Array {
  const safe = sanitizeSingleLinePasteText(raw);
  if (safe.length === 0) return new Uint8Array(0);
  const payload = bracketed ? `${PASTE_START}${safe}${PASTE_END}` : safe;
  return encoder.encode(payload);
}

export function holderDisplayName(holder: ControlHolder | undefined): string | undefined {
  if (!holder) return undefined;
  if (holder.kind === "computer") return "This computer";
  return holder.name ?? undefined;
}

/**
 * Detect whether terminal control shifted to another device AFTER the user captured `expected`
 * (e.g. when selecting lines, opening the menu, or starting a drag).
 * Returns `false` when the terminal was ALREADY Observing the same holder at the same epoch,
 * allowing implicit takeover per Decision 0012; returns `true` when another device took over right before send.
 */
export function hasControlChangedToOther(
  expected: TerminalControlSnapshot | undefined,
  current: TerminalControlSnapshot,
): boolean {
  if (!expected) return false;
  if (current.owner !== "other") return false;
  if (expected.owner !== "other") return true;
  if (current.epoch !== expected.epoch) return true;
  if (
    expected.holder?.kind !== current.holder?.kind ||
    holderDisplayName(expected.holder) !== holderDisplayName(current.holder)
  ) {
    return true;
  }
  return false;
}

/** Join a canonical Files root path with a root-relative POSIX path, preserving Windows backslashes if present. */
export function joinRootAndRelativePath(
  rootPath: string | undefined,
  relativePath: string,
): string | undefined {
  if (!rootPath) return undefined;
  const usesBackslash = rootPath.includes("\\") && !rootPath.includes("/");
  const sep = usesBackslash ? "\\" : "/";
  const trimmedRoot = rootPath.replace(/[\\/]+$/, "");
  const normalizedRel = relativePath.replace(/^\/+/, "");
  if (!normalizedRel) return trimmedRoot || sep;
  const joinedRel = usesBackslash ? normalizedRel.replaceAll("/", "\\") : normalizedRel;
  return `${trimmedRoot}${sep}${joinedRel}`;
}

/**
 * Send a sanitized path or `<relativePath>:<from>-<to>` reference to a live terminal target via guarded paste.
 * Checks pre-send ownership shift, performs implicit takeover on steady Observing terminals, and aborts cleanly
 * if another device took control before or during send.
 */
export async function sendTextToTerminalTarget(
  target: Pick<TerminalSendTarget, "getControlSnapshot" | "guardedPaste"> | undefined,
  rawText: string,
  options?: GuardedPasteOptions & { readonly beforeSend?: () => void },
): Promise<SendToTerminalOutcome> {
  const safe = sanitizeSingleLinePasteText(rawText);
  if (safe.length === 0) {
    return { status: "aborted", reason: "empty" };
  }
  if (!target) {
    return { status: "aborted", reason: "unavailable" };
  }
  const current = target.getControlSnapshot();
  if (hasControlChangedToOther(options?.expectedControl, current)) {
    const holderName = holderDisplayName(current.holder);
    return {
      status: "aborted",
      reason: "taken_over",
      ...(holderName && { holderName }),
    };
  }
  options?.beforeSend?.();
  const result = await target.guardedPaste(safe, options);
  if (result.status === "sent") {
    return { status: "sent", text: safe };
  }
  if (result.status === "unknown") {
    return { status: "unknown" };
  }
  const holderName = holderDisplayName(result.holder);
  return {
    status: "aborted",
    reason: result.reason,
    ...(holderName && { holderName }),
  };
}
