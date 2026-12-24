import { markPhase } from "@sigo/relay/channel-client";
// Terminal observer input: control sync, draft sends, take-control, data writes, and key queuing.
import type { TerminalGrid } from "@sigo/terminals/contract";
import type { MutableRefObject } from "react";

import {
  InputRejected,
  TakeRefused,
  type ChannelControl,
  type TerminalChannel,
} from "./terminal-channel.ts";
import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import { terminalHistory } from "./terminal-history.ts";
import type { TerminalLink } from "./terminal-link.ts";
import { encodeTerminalMessage } from "./terminal-message-encoder.ts";
import { meterClock } from "./terminal-metrics.ts";
import { createKeyQueue } from "./terminal-observer-key-queue.ts";
import {
  fitsGrid,
  sameHolder,
  writable,
  type ChannelCommand,
  type DraftSubmission,
  type MobileTerminalResume,
  type Operation,
  type Viewer,
} from "./terminal-observer-surface.ts";
import type { TerminalModes } from "./ui/index.ts";

/** Asks for `grid` as this holder's PTY size. */
async function resizePty(
  channel: TerminalChannel,
  connection: Viewer,
  epoch: number,
  grid: TerminalGrid,
) {
  connection.pty.expect(grid);
  await channel.resize(epoch, grid);
  connection.targetGrid = grid;
}

export function useTerminalInput(ctx: {
  readonly viewer: MutableRefObject<Viewer | undefined>;
  readonly resumeState: MutableRefObject<MobileTerminalResume | undefined>;
  readonly clipboard: MutableRefObject<TerminalClipboardOperation | undefined>;
  readonly latestModes: MutableRefObject<TerminalModes>;
  readonly draftTarget: ReturnType<
    (typeof import("./terminal-drafts.ts"))["terminalDraftTargetFromLink"]
  >;
  readonly link: TerminalLink;
  readonly draft: string;
  readonly tablet: boolean;
  readonly inputBlocked: boolean;
  readonly keyboardInput: boolean;
  readonly directTyping: boolean;
  readonly active: boolean;
  readonly visible: boolean;
  readonly identityMismatch: boolean;
  readonly readingText: boolean;
  readonly ptyGrid: TerminalGrid | undefined;
  readonly setControl: (control: {
    owner: ChannelControl["owner"];
    holder?: import("@sigo/terminals/contract").ControlHolder | undefined;
    writable: boolean;
  }) => void;
  readonly setOtherInput: (
    value: { holder?: import("@sigo/terminals/contract").ControlHolder | undefined } | undefined,
  ) => void;
  readonly setLost: (
    value: { holder?: import("@sigo/terminals/contract").ControlHolder | undefined } | undefined,
  ) => void;
  readonly setOperation: (operation: Operation | undefined) => void;
  readonly setOperationError: (message: string) => void;
  readonly setDraftRetry: (
    value: { submission: DraftSubmission; outcome: "rejected" | "unknown" } | undefined,
  ) => void;
  readonly setDraft: (update: string | ((current: string) => string)) => void;
  readonly setReplyUnconfirmed: (unconfirmed: boolean) => void;
  readonly enterDirectTyping: () => void;
}) {
  const {
    viewer,
    resumeState,
    clipboard,
    latestModes,
    draftTarget,
    link,
    draft,
    tablet,
    inputBlocked,
    keyboardInput,
    directTyping,
    active,
    visible,
    identityMismatch,
    readingText,
    ptyGrid,
    setControl,
    setOtherInput,
    setLost,
    setOperation,
    setOperationError,
    setDraftRetry,
    setDraft,
    setReplyUnconfirmed,
    enterDirectTyping,
  } = ctx;

  function syncControl(connection: Viewer) {
    if (connection.control)
      setControl({
        owner: connection.control.owner,
        holder: connection.control.holder,
        writable: writable(connection),
      });
  }

  /** Puts this holder's PTY back at its own size when the Host daemon stated another one. */
  function correctGrid(connection: Viewer) {
    if (connection.pty.moved) return;
    if (ptyGrid && connection.targetGrid && !fitsGrid(connection.targetGrid, ptyGrid))
      void runCommand({ kind: "resize", ...ptyGrid });
  }

  /** After a resumed holder's keys: a grid stated while their receipts were pending is corrected first. */
  function continueAfterResume(connection: Viewer) {
    correctGrid(connection);
    keyQueue.continueKeys(connection);
  }

  function receiveControl(connection: Viewer, event: ChannelControl) {
    // Ignore late control events from a superseded or aborted observing attempt (SIGO-257).
    if (viewer.current !== connection || connection.signal.aborted) return;
    const previous = connection.control;
    const hadInput =
      connection.inputHeld === true ||
      previous?.owner === "self" ||
      connection.heldEpoch !== undefined;
    const changed =
      event.owner === "other" &&
      previous !== undefined &&
      (previous.owner !== "other" ||
        previous.epoch !== event.epoch ||
        !sameHolder(previous.holder, event.holder));
    connection.control = event;
    clipboard.current?.controlChanged(event);
    if (__DEV__ && event.owner === "self" && previous?.owner !== "self")
      markPhase(link.reference.environmentId, "terminal-control");
    if (event.owner === "self") connection.inputHeld = true;
    if (changed) {
      setOtherInput({ holder: event.holder });
      if (hadInput) {
        // Another device typed: invalidate stale send intent, keep draft in the composer, and switch back to this device on next send.
        delete connection.resend;
        setLost({ holder: event.holder });
        setOperationError("");
      }
      connection.inputHeld = false;
    } else if (event.owner !== "other") {
      setOtherInput(undefined);
      setLost(undefined);
    }
    if (event.owner !== "self") {
      delete connection.heldEpoch;
      delete connection.targetGrid;
      connection.pty.release();
    } else if (event.grid) {
      connection.targetGrid = event.grid;
      connection.pty.stated();
    }
    syncControl(connection);
    correctGrid(connection);
    if (connection.firstFrameReceived && !inputBlocked) {
      continueReply(connection);
    }
  }

  /** Send the pending draft if any; implicitly take control first if needed. Only one pending draft is kept; newer drafts overwrite older ones. */
  function continueReply(connection: Viewer) {
    const reply = connection.resend;
    if (
      reply === undefined ||
      connection.pending ||
      connection.signal.aborted ||
      !connection.firstFrameReceived ||
      inputBlocked
    )
      return;
    if (!writable(connection)) {
      void takeControl().then((taken) => {
        if (taken) {
          // Flush keys pressed during take-control before sending the queued draft.
          keyQueue.continueKeys(connection);
          continueReply(connection);
        } else {
          keyQueue.abandonQueuedInput(connection);
        }
      });
      return;
    }
    delete connection.resend;
    setLost(undefined);
    setOtherInput(undefined);
    sendText(reply);
  }

  /**
   * Single exit when implicit take-control fails: discard undelivered keys and queued draft so they never
   * replay on a future control event (SIGO-202 A2). Let the user inspect the screen and re-enter input.
   */

  /** Send draft: only triggered manually while observing with a fresh first frame; never sends or auto-replays during disconnect, reconnect, or upstream faults. */
  function sendDraft(enter = true) {
    const connection = viewer.current;
    if (
      inputBlocked ||
      !connection ||
      !connection.firstFrameReceived ||
      (!draft && (tablet || !enter)) ||
      connection.signal.aborted
    )
      return;
    setLost(undefined);
    setOtherInput(undefined);
    setDraftRetry(undefined);
    clipboard.current?.cancel();
    connection.resend = { text: draft, enter };
    connection.draftAt = meterClock();
    continueReply(connection);
  }

  /** Implicit take-control: combines take-control and RESIZE into one record and awaits ack (reconciled by takeId); keys and draft pressed before ack queue locally. */
  async function takeControl(showOperation = true): Promise<boolean> {
    const connection = viewer.current;
    if (
      !connection ||
      connection.signal.aborted ||
      !connection.firstFrameReceived ||
      inputBlocked ||
      writable(connection) ||
      connection.pending
    )
      return false;
    if (!connection.control || !connection.channel) {
      setOperationError("Terminal is not connected yet. Please try again shortly.");
      return false;
    }
    if (!ptyGrid) {
      setOperationError("Terminal view is not ready yet. Please try again shortly.");
      return false;
    }

    connection.pending = "take";
    if (showOperation) setOperation("take");
    setOperationError("");
    try {
      const control = await connection.channel.take(ptyGrid);
      if (viewer.current !== connection || connection.signal.aborted) return false;
      connection.control = control;
      connection.heldEpoch = control.epoch;
      connection.pty.expect(ptyGrid);
      if (control.grid) connection.targetGrid = control.grid;
      connection.inputHeld = true;
      syncControl(connection);
      return true;
    } catch (error) {
      if (viewer.current !== connection || connection.signal.aborted) return false;
      setOperationError(
        error instanceof TakeRefused && error.result === "conflict"
          ? "Another device just took control. Please send again."
          : "Could not take control. Please try again.",
      );
      return false;
    } finally {
      delete connection.pending;
      if (viewer.current === connection && !connection.signal.aborted && showOperation)
        setOperation(undefined);
    }
  }

  async function runCommand(
    command: ChannelCommand,
    submitted?: DraftSubmission,
    fromKeys = false,
  ) {
    const submittedDraft = submitted?.text;
    const connection = viewer.current;
    const channel = connection?.channel;
    const epoch = connection?.heldEpoch;
    if (
      !connection ||
      !channel ||
      epoch === undefined ||
      !connection.firstFrameReceived ||
      inputBlocked ||
      !writable(connection) ||
      connection.pending
    )
      return;

    const startedAt = meterClock();
    connection.pending = command.kind === "data" ? "send" : "resize";
    if (!fromKeys) setOperation(connection.pending);
    if (submittedDraft !== undefined) {
      setOperationError("");
      setReplyUnconfirmed(true);
    }
    try {
      // Wait for Host daemon input ack (SIGO-300): only confirmed once written to the terminal; rejected writes (e.g. stale epoch) wrote zero bytes and hit InputRejected below.
      if (command.kind === "data") {
        // Input is attention: after another viewer moved the PTY, put it back at this device's size first (ADR-0016).
        if (connection.pty.strayed && ptyGrid) await resizePty(channel, connection, epoch, ptyGrid);
        await channel.input(epoch, command.bytes);
      } else await resizePty(channel, connection, epoch, command);
      if (viewer.current !== connection || connection.signal.aborted) return;
      if (command.kind === "data")
        connection.meter?.sent(
          submittedDraft === undefined ? startedAt : (connection.draftAt ?? startedAt),
        );
      if (submittedDraft !== undefined) {
        setReplyUnconfirmed(false);
        setDraft((current) => (current === submittedDraft ? "" : current));
        if (submittedDraft !== "") terminalHistory.record(draftTarget, submittedDraft);
        // Insert without Enter (decision 0129 section 3): finish the line in the terminal's own line editor.
        if (!submitted?.enter) enterDirectTyping();
      }
    } catch (error) {
      if (viewer.current !== connection || connection.signal.aborted) return;
      delete connection.heldEpoch;
      syncControl(connection);
      // outcome_unknown (SIGO-260): bytes may already have reached the terminal; fall through to the unknown-outcome path instead of treating as unsent.
      if (error instanceof InputRejected && error.reason !== "outcome_unknown") {
        // Guaranteed not written to the terminal: keep the draft (restore if cleared), mark "Unsent" with Retry, and drop queued keys for manual retry.
        if (submitted !== undefined) {
          setReplyUnconfirmed(false);
          setDraft((current) => current || submitted.text);
          setDraftRetry({ submission: submitted, outcome: "rejected" });
        } else if (fromKeys) {
          delete connection.keys;
          delete connection.resend;
          setOperationError(
            "Key input was not delivered: control moved to another device. Check the terminal before trying again.",
          );
        }
        return;
      }
      // Channel disconnected: bytes may or may not have arrived; keep draft unconfirmed and never auto-replay.
      // An unconfirmed insert keeps its own Retry, so retrying it still sends no Enter.
      if (submitted && !submitted.enter)
        setDraftRetry({ submission: submitted, outcome: "unknown" });
      if (fromKeys) {
        const retained = resumeState.current;
        if (retained?.href === link.href) {
          retained.setUncertain(true);
          retained.queue.reject();
        }
        delete connection.keys;
        delete connection.resend;
        setOperationError(
          "Key input may not have been delivered. Check the terminal before trying again.",
        );
      } else {
        setOperationError(
          command.kind === "resize" ? "Could not confirm terminal size. Type again to retry." : "",
        );
      }
    } finally {
      delete connection.pending;
      if (viewer.current === connection && !connection.signal.aborted) {
        if (!fromKeys) setOperation(undefined);
        // A correction that arrived while this command was in flight waited for it.
        correctGrid(connection);
        // Continue sending keys pressed mid-flight (taking control first if needed), then flush any queued draft.
        keyQueue.continueKeys(connection);
        continueReply(connection);
      }
    }
  }
  const keyQueue = createKeyQueue({
    viewer,
    resumeState,
    clipboard,
    link,
    keyboardInput,
    directTyping,
    active,
    visible,
    identityMismatch,
    readingText,
    inputBlocked,
    setLost: () => setLost(undefined),
    setOtherInput: () => setOtherInput(undefined),
    setOperationError,
    takeControl,
    runCommand,
  });

  /**
   * Send a message box draft as one unit: one bracketed paste when the program enabled it, then Enter unless the
   * user chose `Insert without Enter` (decision 0129 section 3).
   */
  function sendText({ text, enter }: DraftSubmission) {
    const chunks = encodeTerminalMessage(text, {
      bracketedPaste: latestModes.current.bracketedPaste,
      enter,
    });
    // An empty message box sends Enter alone, so a choice can be confirmed without the keyboard (SIGO-717).
    if (!chunks.length && (text !== "" || !enter)) return;
    void runCommand(
      { kind: "data", bytes: chunks.length ? chunks : [Uint8Array.of(0x0d)] },
      { text, enter },
    );
  }

  return {
    syncControl,
    receiveControl,
    continueReply,
    abandonQueuedInput: keyQueue.abandonQueuedInput,
    sendDraft,
    takeControl,
    runCommand,
    queueReconnectInput: keyQueue.queueReconnectInput,
    sendKeys: keyQueue.sendKeys,
    sendPanelKeys: keyQueue.sendPanelKeys,
    enqueueKeys: keyQueue.enqueueKeys,
    continueAfterResume,
    flushKeys: keyQueue.flushKeys,
    sendText,
  };
}
