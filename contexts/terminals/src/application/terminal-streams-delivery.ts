import type { CoreObservationRoute } from "@sigo/environment/server";

import { sameBytes } from "./stream-splice.ts";
import {
  sameRoute,
  type Stream,
  type Subscriber,
  type TerminalStreamEvent,
} from "./terminal-streams-types.ts";

export interface DeliveryHost {
  readonly highWaterBytes: number;
  resync(stream: Stream, subscriber: Subscriber): void;
}

export function backedUp(host: DeliveryHost, stream: Stream): boolean {
  let receiving = false;
  for (const subscriber of stream.subscribers) {
    if (subscriber.lagging || subscriber.ended) continue;
    if (subscriber.queuedBytes <= host.highWaterBytes) return false;
    receiving = true;
  }
  return receiving;
}

export function resume(host: DeliveryHost, stream: Stream): void {
  if (!stream.paused.length || backedUp(host, stream)) return;
  for (const resolve of stream.paused.splice(0)) resolve();
}

export function route(subscriber: Subscriber, route: CoreObservationRoute): void {
  if (sameRoute(subscriber.route, route)) return;
  subscriber.route = route;
  subscriber.onRoute?.(route);
}

/** Data from the subscriber's channel: drop bytes it already has, stop feeding it while it lags. */
export function deliverData(
  host: DeliveryHost,
  stream: Stream,
  subscriber: Subscriber,
  data: Uint8Array,
): void {
  if (subscriber.lagging || subscriber.ended) return;
  let rest = data;
  if (subscriber.skip) {
    const length = Math.min(subscriber.skip.byteLength, rest.byteLength);
    if (!sameBytes(subscriber.skip.subarray(0, length), rest.subarray(0, length))) {
      // The channels diverged after the splice: the observer's screen can no longer be trusted.
      host.resync(stream, subscriber);
      return;
    }
    const skip = subscriber.skip.subarray(length);
    if (skip.byteLength) subscriber.skip = skip;
    else delete subscriber.skip;
    rest = rest.subarray(length);
    if (!rest.byteLength) return;
  }
  if (subscriber.queuedBytes > host.highWaterBytes && othersKeepUp(host, stream, subscriber)) {
    subscriber.lagging = true;
    delete subscriber.skip;
    resume(host, stream);
    return;
  }
  deliver(subscriber, { kind: "data", data: rest });
}

export function othersKeepUp(host: DeliveryHost, stream: Stream, subscriber: Subscriber): boolean {
  for (const other of stream.subscribers)
    if (
      other !== subscriber &&
      !other.lagging &&
      !other.ended &&
      other.queuedBytes <= host.highWaterBytes
    )
      return true;
  return false;
}

export function deliver(subscriber: Subscriber, event: TerminalStreamEvent): void {
  if (subscriber.ended) return;
  if (event.kind === "resize") subscriber.grid = { cols: event.cols, rows: event.rows };
  else subscriber.queuedBytes += event.data.byteLength;
  subscriber.received = true;
  subscriber.queue.push(event);
  subscriber.wake?.();
}

export function endSubscriber(subscriber: Subscriber, error?: unknown): void {
  if (subscriber.ended) return;
  subscriber.ended = true;
  if (error !== undefined) subscriber.error = error;
  subscriber.wake?.();
}

export async function* readSubscriber(
  host: DeliveryHost,
  subscriber: Subscriber,
): AsyncGenerator<TerminalStreamEvent> {
  for (;;) {
    const next = subscriber.queue.shift();
    if (next) {
      if (next.kind === "data") {
        subscriber.queuedBytes -= next.data.byteLength;
        if (subscriber.stream) resume(host, subscriber.stream);
      }
      yield next;
      continue;
    }
    if (subscriber.lagging && !subscriber.ended && subscriber.stream) {
      // Drained after lagging: catch up through a fresh snapshot instead of the bytes it missed.
      subscriber.lagging = false;
      host.resync(subscriber.stream, subscriber);
      continue;
    }
    if (subscriber.ended) {
      if (subscriber.error !== undefined) throw subscriber.error;
      return;
    }
    await new Promise<void>((resolve) => (subscriber.wake = resolve));
    delete subscriber.wake;
  }
}
