import type { BotMessageInput } from "../contract.ts";
import { isAttachmentGone } from "./bots-errors.ts";
import type { UploadTray } from "./upload-tray.ts";

/** `attachments_gone`: the computer no longer has what was uploaded, so another try uploads it again. */
export type MessageOutcome = "sent" | "not_sent" | "attachments_gone";

/** What became of `sending`. Never rejects: `onFailed` says it to the person. */
export async function messageOutcome(
  sending: Promise<unknown>,
  onFailed: (error: unknown) => void,
): Promise<MessageOutcome> {
  try {
    await sending;
    return "sent";
  } catch (error) {
    onFailed(error);
    return isAttachmentGone(error) ? "attachments_gone" : "not_sent";
  }
}

interface Attempt {
  /** The words and the Attachments. */
  readonly what: string;
  readonly operationId: string;
}
/** The last message of each tray that went without an answer. */
const unanswered = new WeakMap<object, Attempt>();

/**
 * Sends the words with what is in the tray, once that is uploaded. `waits`: it did not go, and everything is where it
 * was, because the destination was gone or another message waits. `nothing`: without words, the only item was not
 * added and says why.
 *
 * What did not go comes back into the tray. It may have arrived all the same, so the same words with the same
 * Attachments go as the same operation again, and the computer keeps one message. Words alone get a new operation each
 * time: a person can mean the same ones twice.
 */
export async function sendWithAttachments<Picked>(
  tray: UploadTray<Picked>,
  {
    text,
    onGoing,
    say,
  }: {
    readonly text: string;
    /** It goes now, so the field is emptied. */
    readonly onGoing: () => void;
    readonly say: (message: BotMessageInput) => Promise<MessageOutcome>;
  },
): Promise<MessageOutcome | "waits" | "nothing"> {
  const batch = await tray.settle();
  if (typeof batch === "string") return "waits";
  if (!text && batch.length === 0) return "nothing";
  onGoing();
  if (batch.length === 0) return say({ text });
  const attachmentIds = batch.map(({ savedAs }) => savedAs);
  const what = JSON.stringify([text, attachmentIds]);
  const before = unanswered.get(tray);
  const operationId = before?.what === what ? before.operationId : crypto.randomUUID();
  unanswered.set(tray, { what, operationId });
  const outcome = await say({ text, attachmentIds, operationId });
  if (outcome === "sent") unanswered.delete(tray);
  else tray.restore(batch, outcome === "attachments_gone");
  return outcome;
}
