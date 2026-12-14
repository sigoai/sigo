import { TERMINAL_RECORDS_TRACE_VERSION, type UpstreamRecord } from "@sigo/terminals/contract";

import type { Sending } from "./channel-mount-types.ts";
import type { FromChannel } from "./channel-protocol.ts";

// Input trace echoes for one ChannelMount (SIGO-289 latency HUD): the first output after a sent input is
// treated as its echo, reported to the main thread, and dropped after five seconds.

interface TracePorts {
  readonly mountId: number;
  readonly revision: () => number | undefined;
  post(message: FromChannel): void;
  send(record: UpstreamRecord): void;
}

export class MountTrace {
  readonly #ports: TracePorts;
  /** Outstanding traces waiting for the first output record after their send. */
  #echoes: Map<number, number> | undefined;

  constructor(ports: TracePorts) {
    this.#ports = ports;
  }

  /** First following output on this mount, a proxy for echo on a general terminal stream. */
  output(): number[] | undefined {
    if (!this.#echoes?.size) return undefined;
    const at = performance.timeOrigin + performance.now();
    const traces: number[] = [];
    for (const [trace, sent] of this.#echoes) {
      if (at - sent > 5000) this.drop(trace);
      else {
        this.#ports.post({ t: "traceEcho", mountId: this.#ports.mountId, trace, at });
        traces.push(trace);
      }
    }
    this.#echoes.clear();
    return traces.length ? traces : undefined;
  }

  drop(trace: number) {
    this.#echoes?.delete(trace);
    this.#ports.post({ t: "traceDropped", mountId: this.#ports.mountId, trace });
  }

  /** Send one traced input record and remember it until the first output; returns false when not traceable. */
  send(
    record: Extract<UpstreamRecord, { kind: "input" }>,
    item: Sending & { kind: "input" },
  ): boolean {
    if (
      item.trace === undefined ||
      item.resent ||
      item.data.byteLength === 0 ||
      record.kind !== "input"
    )
      return false;
    const waiting = (this.#echoes ??= new Map());
    if (item.local && (this.#ports.revision() ?? 0) >= TERMINAL_RECORDS_TRACE_VERSION)
      record.trace = true;
    const at = performance.timeOrigin + performance.now();
    this.#ports.send(record);
    for (const [trace, sent] of waiting) if (at - sent > 5000) this.drop(trace);
    waiting.set(item.trace, at);
    this.#ports.post({ t: "traceSent", mountId: this.#ports.mountId, trace: item.trace, at });
    return true;
  }
}
