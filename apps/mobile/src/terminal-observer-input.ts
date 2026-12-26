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
import { terminalPictures } from "./terminal-pictures.ts";
import { PictureNotSent, sendTerminalPictures } from "./terminal-send-pictures.ts";
import type { TerminalModes } from "./ui/index.ts";

/** Asks for `grid` as this holder's PTY size. */
async function resizePty(
  channel: TerminalChannel,
  connection: Viewer,
  epoch: number,
  grid: TerminalGrid,
) {
  delete connection.movedPty;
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
  readonly inputBlocked: boolean;
  readonly terminalTakesKeys: boolean;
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
  readonly setRejectedDraft: (submission: DraftSubmission | undefined) => void;
  /** The draft reached the terminal: the message box has done its work. */
  readonly onDraftSent: () => void;
  readonly setDraft: (update: string | ((current: string) => string)) => void;
  readonly setReplyUnconfirmed: (unconfirmed: boolean) => void;
}) {
  const {
    viewer,
    resumeState,
    clipboard,
    latestModes,
    draftTarget,
    link,
    draft,
    inputBlocked,
    terminalTakesKeys,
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
    setRejectedDraft,
    onDraftSent,
    setDraft,
    setReplyUnconfirmed,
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
    if (connection.movedPty) return;
    if (ptyGrid && connection.targetGrid && !fitsGrid(connection.targetGrid, ptyGrid))
      void runCommand({ kind: "resize", ...ptyGrid });
  }

  /** After a take: a grid that changed meanwhile is corrected first, then the keys and the draft that waited go out. */
  function continueInput(connection: Viewer) {
    correctGrid(connection);
    keyQueue.continueKeys(connection);
    continueReply(connection);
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
      delete connection.movedPty;
    } else if (event.grid) {
      const { returningGrid } = connection;
      connection.targetGrid = event.grid;
      delete connection.returningGrid;
      delete connection.movedPty;
      // Someone else resized the terminal while this device was away. Coming back is no attention, so their size stays.
      if (returningGrid && !fitsGrid(returningGrid, event.grid)) connection.movedPty = event.grid;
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
      void takeControl("draft").then((taken) => {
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

  /** Send draft: only triggered manually while observing with a fresh first frame; never sends or auto-replays during disconnect, reconnect, or upstream faults. */
  function sendDraft(enter = true) {
    const connection = viewer.current;
    if (inputBlocked || !connection || !connection.firstFrameReceived || connection.signal.aborted)
      return;
    setLost(undefined);
    setOtherInput(undefined);
    setRejectedDraft(undefined);
    clipboard.current?.cancel();
    connection.resend = { text: draft, enter };
    connection.draftAt = meterClock();
    continueReply(connection);
  }

  /**
   * The person turned to this terminal: it takes this device's size (ADR-0016). A refusal stays quiet, because the next
   * attention asks again. Resolves to whether the terminal answered, so an interrupted claim can be repeated.
   */
  async function claimSize(): Promise<boolean> {
    const connection = viewer.current;
    if (!connection) return false;
    if (writable(connection)) {
      if (connection.movedPty && ptyGrid) await runCommand({ kind: "resize", ...ptyGrid });
    } else {
      await takeControl("attention");
    }
    return viewer.current === connection && !connection.signal.aborted;
  }

  /**
   * Implicit take-control: combines take-control and RESIZE into one record and awaits ack (reconciled by takeId); keys and draft pressed before ack queue locally.
   * Input needs a screen to answer to; `attention` asks as soon as the control state is known, so the first screen already has this device's size.
   */
  async function takeControl(reason: "attention" | "draft" | "keys"): Promise<boolean> {
    const connection = viewer.current;
    const quiet = reason === "attention";
    const showOperation = reason === "draft";
    if (
      !connection ||
      connection.signal.aborted ||
      (!quiet && (!connection.firstFrameReceived || inputBlocked)) ||
      writable(connection) ||
      connection.pending
    )
      return false;
    if (!connection.control || !connection.channel) {
      if (!quiet) setOperationError("Terminal is not connected yet. Please try again shortly.");
      return false;
    }
    if (!ptyGrid) {
      if (!quiet) setOperationError("Terminal view is not ready yet. Please try again shortly.");
      return false;
    }

    connection.pending = "take";
    if (showOperation) setOperation("take");
    if (!quiet) setOperationError("");
    try {
      const control = await connection.channel.take(ptyGrid);
      if (viewer.current !== connection || connection.signal.aborted) return false;
      connection.control = control;
      connection.heldEpoch = control.epoch;
      delete connection.movedPty;
      if (control.grid) connection.targetGrid = control.grid;
      connection.inputHeld = true;
      syncControl(connection);
      return true;
    } catch (error) {
      if (viewer.current !== connection || connection.signal.aborted || quiet) return false;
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
        if (connection.movedPty && ptyGrid) await resizePty(channel, connection, epoch, ptyGrid);
        if (submitted)
          await sendTerminalPictures({
            channel,
            epoch,
            target: draftTarget,
            bracketed: latestModes.current.bracketedPaste,
            signal: connection.signal,
          });
        if (command.bytes.length > 0) await channel.input(epoch, command.bytes);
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
        onDraftSent();
      }
    } catch (error) {
      if (viewer.current !== connection || connection.signal.aborted) return;
      if (error instanceof PictureNotSent) {
        // The picture did not get in, so neither did the text after it: both stay in the message box.
        setReplyUnconfirmed(false);
        setOperationError(error.message);
        return;
      }
      delete connection.heldEpoch;
      syncControl(connection);
      // outcome_unknown (SIGO-260): bytes may already have reached the terminal; fall through to the unknown-outcome path instead of treating as unsent.
      if (error instanceof InputRejected && error.reason !== "outcome_unknown") {
        // Guaranteed not written to the terminal: keep the draft (restore if cleared), mark "Unsent" with Retry, and drop queued keys for manual retry.
        if (submitted !== undefined) {
          setReplyUnconfirmed(false);
          setDraft((current) => current || submitted.text);
          setRejectedDraft(submitted);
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
    terminalTakesKeys,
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
   * Send a message box draft as one unit: one bracketed paste when the program enabled it, then Enter unless
   * the person chose `Type without Enter` (decision 0200).
   */
  function sendText({ text, enter }: DraftSubmission) {
    const chunks = encodeTerminalMessage(text, {
      bracketedPaste: latestModes.current.bracketedPaste,
      enter,
    });
    const pictures = terminalPictures.get(draftTarget).length > 0;
    if (!chunks.length && !pictures && (text !== "" || !enter)) {
      // Nothing to type and no Enter either: the choice still closes the message box.
      if (text === "") onDraftSent();
      return;
    }
    // Without text Enter goes alone: it confirms a choice without the keyboard (SIGO-717), or sends the pictures.
    const bytes = chunks.length ? chunks : enter ? [Uint8Array.of(0x0d)] : [];
    void runCommand({ kind: "data", bytes }, { text, enter });
  }

  return {
    syncControl,
    receiveControl,
    continueReply,
    sendDraft,
    claimSize,
    runCommand,
    sendKeys: keyQueue.sendKeys,
    sendPanelKeys: keyQueue.sendPanelKeys,
    continueInput,
    sendText,
  };
}
