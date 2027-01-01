// Terminal observer key queue: reconnect buffering, implicit take-control, and ordered byte flushes.
import { MAX_TERMINAL_INPUT_CHUNK_BYTES } from "@sigo/terminals/contract";
import type { MutableRefObject } from "react";
import { AppState } from "react-native";

import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import { legacyControlKeys } from "./terminal-keys.ts";
import type { TerminalLink } from "./terminal-link.ts";
import {
  writable,
  type ChannelCommand,
  type DraftSubmission,
  type HeldInput,
  type MobileTerminalResume,
  type Viewer,
} from "./terminal-observer-surface.ts";

/** Backspace, in the form in which the native view reports keys. */
const DELETE = btoa("\u007f");

export function createKeyQueue(ctx: {
  readonly viewer: MutableRefObject<Viewer | undefined>;
  readonly resumeState: MutableRefObject<MobileTerminalResume | undefined>;
  readonly clipboard: MutableRefObject<TerminalClipboardOperation | undefined>;
  /** Text typed at a shell prompt that waits for the rest of its line. */
  readonly heldText: MutableRefObject<string>;
  readonly link: TerminalLink;
  /** Whether the native terminal view's keys count: not while the message box has the keyboard. */
  readonly terminalTakesKeys: boolean;
  readonly active: boolean;
  readonly visible: boolean;
  readonly identityMismatch: boolean;
  readonly readingText: boolean;
  readonly inputBlocked: boolean;
  readonly setLost: (value: undefined) => void;
  readonly setOtherInput: (value: undefined) => void;
  readonly setOperationError: (message: string) => void;
  readonly takeControl: (reason: "keys") => Promise<boolean>;
  readonly runCommand: (
    command: ChannelCommand,
    submitted?: DraftSubmission,
    fromKeys?: boolean,
  ) => Promise<void>;
}) {
  const {
    viewer,
    resumeState,
    clipboard,
    heldText,
    link,
    terminalTakesKeys,
    active,
    visible,
    identityMismatch,
    readingText,
    inputBlocked,
    setLost,
    setOtherInput,
    setOperationError,
    takeControl,
    runCommand,
  } = ctx;

  function queueReconnectInput(bytes: readonly number[]) {
    if (!inputBlocked) return false;
    if (
      !active ||
      !visible ||
      identityMismatch ||
      readingText ||
      AppState.currentState !== "active"
    )
      return true;
    const retained = resumeState.current;
    if (retained?.href !== link.href || !retained.cursor)
      setOperationError("Still connecting to the terminal. That key was not sent.");
    else if (retained.uncertain)
      setOperationError(
        "Key input may not have been delivered. Check the terminal before trying again.",
      );
    else retained.queue.push(Uint8Array.from(bytes));
    return true;
  }

  /** Takes what waits, to go in front of the next key. */
  function takeHeld(): number[] {
    const text = heldText.current;
    heldText.current = "";
    return Array.from(new TextEncoder().encode(text));
  }

  function holdInput({ kind, text }: HeldInput) {
    if (kind === "typed") {
      heldText.current += text;
      setLost(undefined);
      setOtherInput(undefined);
    } else if (kind === "release") sendHeld();
    else if (text !== "" && heldText.current.endsWith(text))
      heldText.current = heldText.current.slice(0, -text.length);
    // The key bar sent the text a moment ago, so the program has to delete it.
    else sendKeys(DELETE);
  }

  /** Sends what waits without a key: the keyboard goes away, or the program wrote something else. */
  function sendHeld() {
    const bytes = takeHeld();
    const connection = viewer.current;
    if (!bytes.length || queueReconnectInput(bytes) || !connection) return;
    enqueueKeys(connection, bytes);
  }

  /** The page is about to close its stream, which drops what is still on its way: waits until the terminal has it. */
  async function finishHeld() {
    const connection = viewer.current;
    if (heldText.current === "") return;
    if (connection && writable(connection) && !connection.pending && !connection.keys?.length)
      await runCommand({ kind: "data", bytes: Uint8Array.from(takeHeld()) }, undefined, true);
    else sendHeld();
  }

  /** Key bytes from the native terminal view: queue and send in order; the first key implicitly takes control and waits for ack. A drag scrolls the program also while the message box has the keyboard. */
  function sendKeys(base64: string, scroll = false) {
    const connection = viewer.current;
    if (!terminalTakesKeys && !(scroll && visible)) return;
    const typed = legacyControlKeys(Array.from(atob(base64), (char) => char.charCodeAt(0)));
    const bytes = [...takeHeld(), ...typed];
    if (queueReconnectInput(bytes) || !connection?.firstFrameReceived) return;
    enqueueKeys(connection, bytes);
  }

  /** Bytes from the key bar and arrow pad: enqueue only while actively viewing in foreground with first frame ready; drop immediately when disconnected, backgrounded, or failed. */
  function sendPanelKeys(key: readonly number[]) {
    const connection = viewer.current;
    const bytes = [...takeHeld(), ...key];
    if (
      queueReconnectInput(bytes) ||
      !connection?.firstFrameReceived ||
      AppState.currentState !== "active"
    )
      return;
    enqueueKeys(connection, bytes);
  }

  function enqueueKeys(connection: Viewer, bytes: readonly number[]) {
    if (
      !bytes.length ||
      connection.signal.aborted ||
      !connection.firstFrameReceived ||
      inputBlocked
    )
      return;
    clipboard.current?.cancel();
    // A key event may contain a whole composition. Never cut off part of it or
    // replace keys already queued while waiting for a receipt.
    const queued = (connection.keys ??= []);
    if (queued.length + bytes.length > MAX_TERMINAL_INPUT_CHUNK_BYTES) {
      setOperationError("Terminal input buffer is full. That input was not sent.");
      return;
    }
    for (const byte of bytes) queued.push(byte);
    setLost(undefined);
    setOtherInput(undefined);
    continueKeys(connection);
  }

  /** Flush queued keys in order if holding control, or take control first then flush; discard the queue on failure without auto-replay. */
  function continueKeys(connection: Viewer) {
    if (!connection.keys?.length || connection.pending) return;
    if (connection.signal.aborted || !connection.firstFrameReceived || inputBlocked) {
      delete connection.keys;
      return;
    }
    if (writable(connection)) {
      flushKeys(connection);
      return;
    }
    void takeControl("keys").then((taken) => {
      if (taken) flushKeys(connection);
      else abandonQueuedInput(connection);
    });
  }

  function flushKeys(connection: Viewer) {
    const keys = connection.keys;
    if (!keys?.length || connection.pending || !writable(connection)) return;
    if (connection.signal.aborted) {
      delete connection.keys;
      return;
    }
    delete connection.keys;
    void runCommand({ kind: "data", bytes: Uint8Array.from(keys) }, undefined, true);
  }

  return {
    sendKeys,
    holdInput,
    finishHeld,
    sendPanelKeys,
    continueKeys,
    flushKeys,
    enqueueKeys,
    queueReconnectInput,
    abandonQueuedInput,
  };
}

/**
 * Discards undelivered keys and the queued draft when a take-control fails, so they never replay on a future control
 * event (SIGO-202 A2). The user looks at the screen and enters them again.
 */
export function abandonQueuedInput(connection: Viewer) {
  delete connection.keys;
  delete connection.resend;
}
