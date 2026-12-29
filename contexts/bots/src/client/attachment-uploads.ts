import { isDaemonRpcError, type DaemonRpcClient } from "@sigo/daemon-protocol";

import {
  ATTACHMENT_OVER_SIZE,
  MAX_ATTACHMENT_BYTES,
  type PutBotAttachmentRequest,
} from "../contract.ts";
import { attachmentTrouble } from "./bots-errors.ts";
import { putBotAttachment, removeBotAttachment } from "./bots-rpc.ts";

/** Ten of 20 MB at once are more than a connection keeps for all that is on its way. */
const AT_ONCE = 2;

/** Lets only so many run, and the others wait for their turn. */
function turns(most: number) {
  let running = 0;
  const next: (() => void)[] = [];
  return async function inTurn<Result>(work: () => Promise<Result>): Promise<Result> {
    if (running === most) await new Promise<void>((resolve) => next.push(resolve));
    else running += 1;
    try {
      return await work();
    } finally {
      const waiting = next.shift();
      if (waiting) waiting();
      else running -= 1;
    }
  };
}
const inTurn = turns(AT_ONCE);

/** What a person added to a message. Its bytes are read only when it is its turn. */
export interface AttachmentToUpload {
  readonly name: string;
  readonly read: () => Promise<Uint8Array>;
}

/** The ID of the Attachment, for the message that takes it; or what stands beside it. */
export type AttachmentUploadResult =
  | {
      readonly savedAs: string;
      /** Of its bytes, which the computer has read. It can be a file with the name of a picture. */
      readonly isImage: boolean;
    }
  | { readonly problem: string; readonly again: boolean };

export interface AttachmentUploads {
  /**
   * Never rejects. The same operation ID gives the same Attachment, so another try cannot make a second one. A signal
   * that aborts with `taken_out` means that the person took it out of the message: what arrives anyway is deleted.
   */
  readonly upload: (
    file: AttachmentToUpload,
    signal: AbortSignal,
    operationId: string,
  ) => Promise<AttachmentUploadResult>;
  /** Deletes one that no message took. */
  readonly discard: (attachmentId: string) => void;
}

/** Uploads what goes with the next message to a Bot: Attachments that wait on its computer (ADR-0124). */
export function attachmentUploads(
  rpc: DaemonRpcClient,
  { botId, conversationId }: Pick<PutBotAttachmentRequest, "botId" | "conversationId">,
  computerName: string,
): AttachmentUploads {
  function discard(attachmentId: string) {
    // The computer deletes one that no message took after a day, so a failure leaves nothing behind for good.
    void removeBotAttachment(rpc, { botId, conversationId, attachmentId }).catch(() => undefined);
  }

  async function put(
    { name, read }: AttachmentToUpload,
    signal: AbortSignal,
    operationId: string,
  ): Promise<AttachmentUploadResult> {
    signal.throwIfAborted();
    const data = await read();
    signal.throwIfAborted();
    if (data.length > MAX_ATTACHMENT_BYTES) return { problem: ATTACHMENT_OVER_SIZE, again: false };
    // Taken out by the person while it is on its way, it may be there already, and only the answer says as what.
    const cut = new AbortController();
    signal.addEventListener("abort", () => signal.reason !== "taken_out" && cut.abort());
    const request = { botId, conversationId, operationId, name, data };
    const attachment = await putBotAttachment(rpc, request, cut.signal);
    if (signal.reason === "taken_out") discard(attachment.id);
    return { savedAs: attachment.id, isImage: attachment.kind.type === "image" };
  }

  /**
   * Without an answer of the computer the connection was cut, as it is after an app was not on the screen while the
   * person chose a file. The next call waits for a new one, and the same operation ID stores nothing twice.
   */
  async function putAgain(...upload: Parameters<typeof put>): Promise<AttachmentUploadResult> {
    try {
      return await put(...upload);
    } catch (error) {
      if (isDaemonRpcError(error)) throw error;
      return put(...upload);
    }
  }

  return {
    async upload(file, signal, operationId) {
      try {
        return await inTurn(() => putAgain(file, signal, operationId));
      } catch (error) {
        const { text, again } = attachmentTrouble(error, computerName);
        return { problem: text, again };
      }
    },
    discard,
  };
}
