import type { TerminalGrid } from "../contract.ts";
import { deliver } from "./terminal-streams-delivery.ts";
import {
  OWN_SIZE_ECHO_MS,
  sameGrid,
  sameRoute,
  type Channel,
  type Lease,
  type Stream,
  type TerminalSizeEvent,
  type TerminalStreamCommand,
} from "./terminal-streams-types.ts";

export function sendCommand(stream: Stream, lease: Lease, command: TerminalStreamCommand): boolean {
  if (lease.released || stream.lease !== lease) return false;
  let channel: Channel | undefined;
  for (let index = stream.channels.length - 1; index >= 0; index -= 1) {
    const candidate = stream.channels[index];
    if (candidate?.owner === lease && candidate.attached && candidate.send) {
      channel = candidate;
      break;
    }
  }
  if (!channel?.send || (lease.expected && !sameRoute(channel.route, lease.expected))) return false;
  if (command.kind === "facts") lease.display = { ...lease.display, ...command.display };
  if (!channel.send(command)) return false;
  if (command.kind === "resize") {
    lease.grid = { cols: command.cols, rows: command.rows };
    const at = performance.now();
    lease.sent.push({ grid: lease.grid, at });
    while (lease.sent.length > 8 || (lease.sent[0] && at - lease.sent[0].at > OWN_SIZE_ECHO_MS))
      lease.sent.shift();
    activeResized(stream, lease.grid);
  }
  return true;
}

/** Core sized a terminal's PTY: forward sizes set by another viewer while an active channel serves the stream. */
export function coreSized(
  streams: Map<string, Stream>,
  { coreId, address, cols, rows }: TerminalSizeEvent,
): void {
  const stream = streams.get(JSON.stringify([coreId, address]));
  const target = stream?.channels.at(-1);
  if (!stream || target?.mode !== "active" || !target.attached) return;
  const grid = { cols, rows };
  const now = performance.now();
  const echo = stream.lease?.sent.some(
    (sent) => sameGrid(sent.grid, grid) && now - sent.at <= OWN_SIZE_ECHO_MS,
  );
  if (!echo) activeResized(stream, grid);
}

/** The PTY now has `grid`: tell observers of active channels, which receive no RESIZE frames from core. */
export function activeResized(stream: Stream, grid: TerminalGrid): void {
  for (const channel of stream.channels) {
    if (channel.mode !== "active" || !channel.attached) continue;
    channel.grid = grid;
    for (const subscriber of channel.subscribers)
      if (!sameGrid(subscriber.grid, grid)) deliver(subscriber, { kind: "resize", ...grid });
  }
}
