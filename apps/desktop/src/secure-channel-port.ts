import { LOCAL_CHANNEL_FRAME_BYTES } from "@sigo/relay/contract";
import type { MessagePortMain } from "electron";

type FrameListener = (bytes: Uint8Array<ArrayBuffer>) => void;
type CloseListener = (reason?: unknown) => void;

/** The privileged utility-process port was transferred with a Local owner cookie. */
export function secureChannelPort(port: MessagePortMain) {
  const messageListeners = new Set<FrameListener>();
  const closeListeners = new Set<CloseListener>();
  let closed: Error | undefined;
  function close(reason?: unknown) {
    if (closed) return;
    closed = reason instanceof Error ? reason : new Error("Local channel port closed.");
    for (const listener of closeListeners) listener(closed);
    messageListeners.clear();
    closeListeners.clear();
    port.postMessage(null);
    port.close();
  }
  port.on("message", ({ data }: { data: unknown }) => {
    if (closed) return;
    if (data === null) return close();
    if (
      !ArrayBuffer.isView(data) ||
      Object.prototype.toString.call(data) !== "[object Uint8Array]" ||
      !data.byteLength ||
      data.byteLength > LOCAL_CHANNEL_FRAME_BYTES
    )
      return close(new Error("Invalid Local channel port frame."));
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    for (const listener of messageListeners) listener(bytes);
  });
  port.on("close", close);
  return {
    maxFrameSize: LOCAL_CHANNEL_FRAME_BYTES,
    async open() {
      if (closed) throw closed;
      port.start();
    },
    async writable() {
      if (closed) throw closed;
    },
    async send(bytes: Uint8Array<ArrayBuffer>) {
      if (closed) throw closed;
      if (!bytes.byteLength || bytes.byteLength > LOCAL_CHANNEL_FRAME_BYTES)
        throw new Error("Invalid Local channel frame.");
      port.postMessage(bytes);
    },
    close,
    onClose(listener: CloseListener) {
      if (closed) listener(closed);
      else closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    onMessage(listener: FrameListener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
  };
}
