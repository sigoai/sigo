import { WebSocket, type RawData } from "ws";

type Message = { binary: boolean; bytes: Buffer };

/** Bounds messages delivered in one socket read and lets each consumer pace subsequent reads. */
export async function* terminalSocketMessages(
  peer: WebSocket,
  signal: AbortSignal,
): AsyncGenerator<Message> {
  const messages: Message[] = [];
  let bytes = 0;
  let ended = peer.readyState >= WebSocket.CLOSING;
  let wake: (() => void) | undefined;
  function close() {
    ended = true;
    wake?.();
  }
  function message(data: RawData, binary: boolean) {
    const chunk = Buffer.isBuffer(data)
      ? data
      : Array.isArray(data)
        ? Buffer.concat(data)
        : Buffer.from(data);
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024 || messages.length >= 128) {
      peer.terminate();
      return;
    }
    peer.pause();
    messages.push({ binary, bytes: chunk });
    wake?.();
  }
  peer.on("message", message);
  peer.on("close", close);
  peer.on("error", close);
  signal.addEventListener("abort", close, { once: true });
  try {
    while (!signal.aborted) {
      const next = messages.shift();
      if (next) {
        bytes -= next.bytes.length;
        yield next;
        continue;
      }
      if (ended) break;
      await new Promise<void>((resolve) => {
        wake = resolve;
        peer.resume();
      });
      wake = undefined;
    }
  } finally {
    peer.off("message", message);
    peer.off("close", close);
    peer.off("error", close);
    signal.removeEventListener("abort", close);
    if (peer.readyState === WebSocket.OPEN) peer.resume();
  }
}

export function sendTerminalSocket(peer: WebSocket, bytes: Uint8Array | string): Promise<void> {
  if (peer.readyState !== WebSocket.OPEN)
    return Promise.reject(new Error("Terminal connection closed."));
  return new Promise((resolve, reject) =>
    peer.send(bytes, (error) => (error ? reject(error) : resolve())),
  );
}
