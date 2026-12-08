import type { OpenRelaySocket } from "@sigo/relay/client";

// Traffic readings over Relay (SIGO-294: before/after comparison when switching the observe stream from JSON to binary records): counted and logged only in dev builds,
// never in release builds. Accounted per tunnel's first request path, plus totals across all tunnels (including takeover and input tunnel overhead).

export interface RelayTraffic {
  /** Received WebSocket bytes (ciphertext, including handshake and heartbeats). */
  down: number;
  /** Sent WebSocket bytes. */
  up: number;
  /** Number of opened tunnels. */
  tunnels: number;
}

const totals: RelayTraffic = { down: 0, up: 0, tunnels: 0 };
const byPath = new Map<string, RelayTraffic>();

function size(data: unknown) {
  if (typeof data === "string") return data.length;
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  return 0;
}

/** Wrap a tunnel opener for a path with byte counting; returns the opener unchanged outside dev builds. Resets on reopen (readings reflect the latest tunnel). */
export function countRelayTraffic(path: string, open: OpenRelaySocket): OpenRelaySocket {
  if (!__DEV__) return open;
  return (url, protocols) => {
    const socket = open(url, protocols);
    const traffic: RelayTraffic = { down: 0, up: 0, tunnels: 1 };
    byPath.set(path, traffic);
    totals.tunnels += 1;
    socket.addEventListener("message", ({ data }: MessageEvent) => {
      const bytes = size(data);
      traffic.down += bytes;
      totals.down += bytes;
    });
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      const bytes = size(data);
      traffic.up += bytes;
      totals.up += bytes;
      send(data);
    };
    return socket;
  };
}

/** Log a metric line in dev builds: `[sigo-metrics] <event> {...}`, collected from Metro / device logs during verification. */
export function logRelayMetric(event: string, path: string, detail: Record<string, number> = {}) {
  if (!__DEV__) return;
  const tunnel = byPath.get(path);
  console.log(
    `[sigo-metrics] ${event} ${JSON.stringify({
      ...detail,
      path,
      tunnelDown: tunnel?.down ?? 0,
      tunnelUp: tunnel?.up ?? 0,
      totalDown: totals.down,
      totalUp: totals.up,
      tunnels: totals.tunnels,
    })}`,
  );
}
