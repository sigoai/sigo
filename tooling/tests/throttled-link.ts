import { createServer, connect, type Server, type Socket } from "node:net";

// Simulated link (SIGO-189 extracted from relay-host-throttle.spec; shared with SIGO-191 predictive echo acceptance).

/**
 * Simulated link (TCP proxy): delays both directions by `oneWayMs`; client -> target direction (Host daemon -> Relay,
 * i.e. downstream screen diffs) is additionally queued at `rate` bytes/s. Records actual bytes sent per second in that direction.
 */
export async function startLink(
  target: { host: string; port: number },
  oneWayMs: number,
  rate: number,
) {
  const sockets = new Set<Socket>();
  const samples: { at: number; bytes: number }[] = [];
  let upFreeAt = 0;
  const server: Server = createServer((client) => {
    const upstream = connect(target.port, target.host);
    sockets.add(client).add(upstream);
    const pipe = (from: Socket, to: Socket, limited: boolean) => {
      // One queue per direction sorted by delivery time, with a single timer on the head item: preserves TCP byte order (per-chunk timers can reorder at sub-millisecond granularity).
      const queue: { at: number; chunk: Buffer | undefined }[] = [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const drain = () => {
        timer = undefined;
        while (queue[0] && queue[0].at <= Date.now()) {
          const { chunk } = queue.shift()!;
          if (!chunk) to.end();
          else {
            if (limited) samples.push({ at: Date.now(), bytes: chunk.length });
            if (!to.destroyed) to.write(chunk);
          }
        }
        if (queue[0]) timer = setTimeout(drain, Math.max(queue[0].at - Date.now(), 0));
      };
      const enqueue = (at: number, chunk: Buffer | undefined) => {
        queue.push({ at: Math.max(at, queue.at(-1)?.at ?? 0), chunk });
        if (!timer) timer = setTimeout(drain, Math.max(queue[0]!.at - Date.now(), 0));
      };
      from.on("data", (chunk: Buffer) => {
        const now = Date.now();
        let at = now + oneWayMs;
        if (limited) {
          const start = Math.max(now, upFreeAt);
          upFreeAt = start + (chunk.length / rate) * 1000;
          at = upFreeAt + oneWayMs;
        }
        enqueue(at, chunk);
      });
      from.on("end", () => enqueue(Date.now() + oneWayMs, undefined));
      from.on("error", () => to.destroy());
    };
    pipe(client, upstream, true);
    pipe(upstream, client, false);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("代理没有端口");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    /** Total bytes and per-second bytes sent in this direction within the [from, to) time window. */
    traffic(from: number, to: number) {
      const inWindow = samples.filter(({ at }) => at >= from && at < to);
      const perSecond: number[] = [];
      for (const { at, bytes } of inWindow) {
        const slot = Math.floor((at - from) / 1000);
        perSecond[slot] = (perSecond[slot] ?? 0) + bytes;
      }
      const total = inWindow.reduce((sum, { bytes }) => sum + bytes, 0);
      return {
        bytes: total,
        bytesPerSecond: Math.round((total * 1000) / (to - from)),
        maxSecond: perSecond.reduce((max, value) => Math.max(max, value ?? 0), 0),
      };
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
