import { align, ByteLog, type Alignment } from "./stream-splice.ts";
import { deliver } from "./terminal-streams-delivery.ts";
import {
  SPLICE_LOG_BYTES,
  type Channel,
  type Stream,
  type Subscriber,
} from "./terminal-streams-types.ts";

export interface CutoverHost {
  resync(stream: Stream, subscriber: Subscriber): void;
  assign(subscriber: Subscriber, channel: Channel): void;
  join(stream: Stream, subscriber: Subscriber): void;
  reconcile(stream: Stream): void;
  scheduleCutover(stream: Stream): void;
}

/** Splice observers of older channels onto the target, then close the older channels. */
export function cutover(
  host: CutoverHost,
  stream: Stream,
  now: number,
  quietMs: number,
  maxHandoffMs: number,
): void {
  const target = stream.channels.at(-1);
  if (!target?.attached || stream.channels.length < 2) return;
  for (const channel of stream.channels.slice(0, -1)) {
    if (!channel.subscribers.size) {
      retire(stream, channel);
      continue;
    }
    // Both snapshots must have arrived: a target's snapshot is never delivered to observers moved onto it.
    if (!target.started || !channel.started) continue;
    const skipping = [...channel.subscribers].some((subscriber) => subscriber.skip);
    const found = skipping ? undefined : alignment(channel, target, now, quietMs);
    if (found) {
      splice(host, stream, channel, target, found);
      continue;
    }
    if (now >= Math.max(channel.startedAt, target.startedAt) + maxHandoffMs) {
      for (const subscriber of Array.from(channel.subscribers)) host.resync(stream, subscriber);
      retire(stream, channel);
    }
  }
  host.scheduleCutover(stream);
}

/** Where `channel` and `target` carry the same PTY byte boundary, if known yet. */
export function alignment(
  channel: Channel,
  target: Channel,
  now: number,
  quietMs: number,
): Alignment | undefined {
  // Both quiet: core fanned the same output to both and everything has been pulled, so their ends coincide.
  if (now >= Math.max(channel.lastEventAt, target.lastEventAt) + quietMs)
    return { olderAt: channel.received, newerAt: target.received };
  if (!channel.log || !target.log) return undefined;
  const found = align(channel.log, target.log);
  return found === "ambiguous" ? undefined : found;
}

/** Move `channel`'s observers onto `target` so they continue exactly where `channel` left them. */
export function splice(
  host: CutoverHost,
  stream: Stream,
  channel: Channel,
  target: Channel,
  { olderAt, newerAt }: Alignment,
): void {
  // `channel.received` (everything its observers have) is the same PTY position as `resumeAt` on the target.
  const resumeAt = newerAt + (channel.received - olderAt);
  const ahead =
    resumeAt > target.received
      ? channel.log?.bytes(olderAt + (target.received - newerAt), channel.received)
      : undefined;
  const behind =
    resumeAt < target.received ? target.log?.bytes(resumeAt, target.received) : undefined;
  for (const subscriber of Array.from(channel.subscribers)) {
    host.assign(subscriber, target);
    if (subscriber.lagging) continue;
    if (ahead) subscriber.skip = ahead;
    if (behind) deliver(subscriber, { kind: "data", data: behind });
  }
  retire(stream, channel);
}

export function retire(stream: Stream, channel: Channel): void {
  const index = stream.channels.indexOf(channel);
  if (index >= 0) stream.channels.splice(index, 1);
  channel.controller.abort();
  syncLogs(stream);
  // A pump paused on backpressure sees its abort once woken; the others go back to waiting.
  for (const resolve of stream.paused.splice(0)) resolve();
}

/** Keep recent bytes of every channel while a cutover is pending, and none otherwise. */
export function syncLogs(stream: Stream): void {
  const pending = stream.channels.length > 1;
  for (const channel of stream.channels) {
    if (!pending) delete channel.log;
    else channel.log ??= new ByteLog(channel.received, SPLICE_LOG_BYTES);
  }
}
