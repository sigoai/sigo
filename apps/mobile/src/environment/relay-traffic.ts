type OpenSocket = (url: URL, protocols: string[]) => WebSocket;

// Ciphertext from one Secure channel can belong to multiple operations. Count traffic at the carrier.
const totals = { totalDown: 0, totalUp: 0, channels: 0 };

function size(data: unknown) {
  if (typeof data === "string") return data.length;
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return data.byteLength;
  return 0;
}

export function countRelayTraffic(open: OpenSocket): OpenSocket {
  if (!__DEV__) return open;
  return (url, protocols) => {
    const socket = open(url, protocols);
    totals.channels += 1;
    socket.addEventListener("message", ({ data }: MessageEvent) => {
      totals.totalDown += size(data);
    });
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      totals.totalUp += size(data);
      send(data);
    };
    return socket;
  };
}

export function logRelayMetric(event: string, path: string, detail: Record<string, number> = {}) {
  if (__DEV__)
    console.log(`[sigo-metrics] ${event} ${JSON.stringify({ ...detail, path, ...totals })}`);
}
