import type { UplinkReceipt } from "@sigo/terminals/client";
import type { InputReceipt } from "@sigo/terminals/contract";

import type { Sending, Tracked } from "./channel-mount-types.ts";
import { sendings } from "./channel-mount-types.ts";
import type { FromChannel } from "./channel-protocol.ts";

interface ReceiptHost {
  readonly mountId: number;
  readonly receipt: (record: InputReceipt) => UplinkReceipt<Tracked> | undefined;
  readonly takeInflight: (from?: number) => Tracked[];
  readonly forget: (token: Tracked) => void;
  readonly queue: Sending[];
  readonly holding: () => boolean;
  setAwaitingTake: (awaiting: boolean) => void;
  post(message: FromChannel): void;
  dropTrace(trace: number): void;
  reportUnsent: (items: Sending[]) => void;
  reportUnknown: (items: Sending[]) => void;
}

// Input and image receipts for one ChannelMount (SIGO-300, SIGO-353): accepted tokens settle, stale-epoch and
// not-held rejections reclaim the rejected window for one ordered resend, and lost receipts report unknown.

export function handleReceipt(host: ReceiptHost, record: InputReceipt) {
  const answer = host.receipt(record);
  // Already put back in queue with an earlier rejected item (or mount already ended): ignore this receipt.
  // A query answer's receipt only settles it: a rejected answer is dropped, never resent (SIGO-353).
  if (!answer || answer.token.kind === "answer") return;
  const { token } = answer;
  const trace = token.kind === "input" ? token.trace : undefined;
  if (answer.result === "accepted") {
    if (token.kind === "input" && token.guardedId !== undefined)
      host.post({
        t: "guardedInput",
        mountId: host.mountId,
        guardedId: token.guardedId,
        result: "accepted",
      });
    if (trace !== undefined && !token.resent && record.result === "accepted")
      host.post({ t: "traceReceipt", mountId: host.mountId, trace, at: record.writtenAt });
    return;
  }
  if (trace !== undefined) host.dropTrace(trace);
  if (token.kind === "input" && token.guardedId !== undefined) {
    host.forget(token);
    host.post({
      t: "guardedInput",
      mountId: host.mountId,
      guardedId: token.guardedId,
      result: answer.reason === "outcome_unknown" ? "unknown" : "aborted",
    });
    return;
  }
  const retry = answer.reason === "stale_epoch" || answer.reason === "not_held";
  if (!retry) {
    // Unwritable or mount gone: only this item is unsent (remaining chunks of the same image are cancelled with it), while others wait for their receipts.
    // Receipt lost (outcome_unknown, SIGO-260): may already be written to terminal, report outcome unknown without replaying.
    host.forget(token);
    if (answer.reason === "outcome_unknown") host.reportUnknown([token]);
    else host.reportUnsent([token]);
    return;
  }
  // Later items sent in the same epoch will also be rejected: reclaim together (remaining chunks of the same image are cancelled with it).
  const rejected = [token, ...sendings(host.takeInflight(record.seq))].filter(
    (item, index, all) => all.indexOf(item) === index,
  );
  const back: Sending[] = [];
  for (const item of rejected)
    if (item.kind === "input" && item.guardedId !== undefined) {
      host.post({
        t: "guardedInput",
        mountId: host.mountId,
        guardedId: item.guardedId,
        result: "aborted",
      });
    } else if (item.resent) host.reportUnsent([item]);
    else {
      if (item.kind === "input" && item.trace !== undefined && item.trace !== trace)
        host.dropTrace(item.trace);
      back.push({ ...item, resent: true });
    }
  // Sent earlier than items already in the queue: unshift back to head in original order.
  host.queue.unshift(...back);
  // If a take is already in flight, queue behind its receipt; otherwise ask main thread to retake (it decides whether and at what size to take).
  if (back.length && !host.holding()) {
    host.setAwaitingTake(true);
    host.post({ t: "retake", mountId: host.mountId });
  }
}
