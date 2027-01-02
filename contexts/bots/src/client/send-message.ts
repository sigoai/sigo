import type { BotMessageInput } from "../contract.ts";
import type { UploadTray } from "./upload-tray.ts";

/**
 * `not_sent`: the message stands in the conversation and says why. `attachments_gone`: the computer no longer has what
 * was uploaded, so the words and what came with them are back where they were written.
 */
export type MessageOutcome = "sent" | "not_sent" | "attachments_gone";

/**
 * Sends the words with what is in the tray, once that is uploaded. `waits`: it did not go, and everything is where it
 * was, because the destination was gone or another message waits. `nothing`: without words, the only item was not
 * added and says why.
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
  const attachments = batch.map(({ attachment }) => {
    if (!attachment) throw new Error("The tray of a Bot holds Attachments only.");
    return attachment;
  });
  const outcome = await say({ text, ...(attachments.length > 0 && { attachments }) });
  if (outcome === "attachments_gone") tray.restore(batch, true);
  return outcome;
}
