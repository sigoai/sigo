import { attachmentTrouble, putBotAttachment, removeBotAttachment } from "@sigo/bots/client";
import {
  ATTACHMENT_OVER_SIZE,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  TOO_MANY_ATTACHMENTS,
} from "@sigo/bots/contract";
import type { AttachmentPlace } from "@sigo/bots/headless";

import { IMAGE_TYPES } from "../../ui/lib/image-types.ts";
import type { ImageDestination } from "../../ui/use-composer-images.ts";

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

/** Images of a message to a Bot: Attachments that wait on its computer for the message (ADR-0124). */
export function botImageDestination(
  { target: { rpc }, botId, conversationId }: AttachmentPlace,
  { online, computerName }: { readonly online: boolean; readonly computerName: string },
): ImageDestination {
  function discard(attachmentId: string) {
    // The computer deletes one that no message took after a day, so a failure leaves nothing behind for good.
    void removeBotAttachment(rpc, { botId, conversationId, attachmentId }).catch(() => undefined);
  }

  async function put(file: File, signal: AbortSignal, id: string) {
    signal.throwIfAborted();
    const data = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    // Taken out by the person while it is on its way, it may be there already, and only the answer says as what.
    const cut = new AbortController();
    signal.addEventListener("abort", () => signal.reason !== "taken_out" && cut.abort());
    const request = { botId, conversationId, operationId: `web_${id}`, name: file.name, data };
    const attachment = await putBotAttachment(rpc, request, cut.signal);
    if (signal.reason === "taken_out") discard(attachment.id);
    return attachment.id;
  }

  return {
    unsaved: "stays",
    reachable: online,
    limits: {
      types: IMAGE_TYPES,
      size: { max: MAX_ATTACHMENT_BYTES, problem: ATTACHMENT_OVER_SIZE },
      count: { max: MAX_MESSAGE_ATTACHMENTS, problem: TOO_MANY_ATTACHMENTS },
    },
    async upload(file, signal, id) {
      try {
        return { savedAs: await inTurn(() => put(file, signal, id)) };
      } catch (error) {
        const { text, again } = attachmentTrouble(error, computerName);
        return { problem: text, again };
      }
    },
    discard,
  };
}
