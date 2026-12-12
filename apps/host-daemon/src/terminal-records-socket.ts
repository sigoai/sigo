import type { StreamTunnelRoute } from "@sigo/relay/contract";
import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_CONTENT_TYPE,
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
} from "@sigo/terminals/contract";

import type { StreamChannelRegistration } from "./stream-socket.ts";
import type { TerminalDataChannels } from "./terminal-data-channel.ts";

// Terminal data channel registration (ADR-0028, SIGO-284, SIGO-419):
// only terminal-specific route metadata and `TerminalDataChannels` open/authorize bindings live here;
// WebSocket upgrade validation and Relay tunneling are handled by the generic streaming tunnel.

export const TERMINAL_RECORDS_STREAM_ROUTE: StreamTunnelRoute = {
  path: TERMINAL_RECORDS_PATH,
  protocol: TERMINAL_RECORDS_PROTOCOL,
  contentType: TERMINAL_RECORDS_CONTENT_TYPE,
  maxMessageBytes: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  unavailableError: "records_unavailable",
};

/** Builds the Host daemon stream channel registration for the terminal data channel. */
export function terminalRecordsChannel(channels: TerminalDataChannels): StreamChannelRegistration {
  return {
    route: TERMINAL_RECORDS_STREAM_ROUTE,
    protocolMismatchError: "terminal_records_protocol_mismatch",
    authorize: (access, proof) => channels.authorize(access, proof),
    open: (access, ws) => {
      const channel = channels.open(access, {
        send: (bytes) => ws.send(bytes),
        drained: () => ws.drained(),
        close: (reason) => ws.close(reason === "protocol_error" ? 1002 : 1000, reason),
      });
      return { message: (data) => channel.receive(data), close: () => channel.close() };
    },
  };
}
