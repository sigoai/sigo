import { once } from "node:events";

import { MAX_TERMINAL_RECORDS_MESSAGE_BYTES } from "@sigo/terminals/contract";
import { WebSocket } from "ws";

import type { TerminalAttachCall } from "./cli-terminal-attach-contract.ts";
import { sendTerminalSocket, terminalSocketMessages } from "./cli-terminal-socket.ts";
import { CLI_TERMINAL_ATTACH_PATH } from "./native-caller.ts";
import { environmentSocketPath, resolvePrivateEnvironmentSocket } from "./protocol-socket-path.ts";

export {
  CLI_TERMINAL_MOUNT_ID,
  terminalAttachStatusSchema,
  type TerminalAttachCall,
  type TerminalAttachStatus,
} from "./cli-terminal-attach-contract.ts";

export interface NativeTerminalAttachment {
  messages: ReturnType<typeof terminalSocketMessages>;
  send(bytes: Uint8Array): Promise<void>;
  close(): void;
}

export async function openNativeTerminalAttach(
  stateDirectory: string,
  call: TerminalAttachCall,
  signal: AbortSignal,
): Promise<NativeTerminalAttachment> {
  const path = environmentSocketPath(stateDirectory);
  resolvePrivateEnvironmentSocket(path);
  signal.throwIfAborted();
  const peer = new WebSocket(`ws+unix://${path}:${CLI_TERMINAL_ATTACH_PATH}`, {
    perMessageDeflate: false,
    maxPayload: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
    handshakeTimeout: 4_000,
  });
  peer.on("error", () => undefined);
  const close = () => peer.terminate();
  signal.addEventListener("abort", close, { once: true });
  peer.once("close", () => signal.removeEventListener("abort", close));
  try {
    await once(peer, "open", { signal });
  } catch (error) {
    close();
    throw error;
  }
  async function* read() {
    // Start listening before the daemon can reply to the request.
    const messages = terminalSocketMessages(peer, signal);
    const first = messages.next();
    try {
      await sendTerminalSocket(peer, JSON.stringify(call));
      const { value, done } = await first;
      if (!done) yield value;
      yield* messages;
    } finally {
      close();
      await messages.return(undefined);
    }
  }
  return {
    messages: read(),
    send: (bytes) => sendTerminalSocket(peer, bytes),
    close,
  };
}
