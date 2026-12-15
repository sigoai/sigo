import { encodeOpenHeader } from "../../../packages/daemon-protocol/src/index.ts";
import {
  TERMINAL_RECORDS_MUX_METHOD,
  wrapMuxStreamAsRecordsChannel,
  type ProtoRecordsChannel,
} from "./local-client.ts";
import { connectProtoLoopbackDaemon } from "./local-owner.ts";

/**
 * Open a standalone rev-7 terminal records channel over the Rust loopback WebSocket mux gateway
 * (`/api/channel/local`) authenticated with a real Local owner session `cookie`.
 */
export async function openProtoLoopbackRecordsChannel(
  origin: string | URL,
  cookie: string,
  signal?: AbortSignal,
): Promise<ProtoRecordsChannel> {
  const client = await connectProtoLoopbackDaemon(origin, cookie, signal);
  try {
    const metadata = encodeOpenHeader({
      method: TERMINAL_RECORDS_MUX_METHOD,
      deadlineMs: 0,
      traceId: "",
    });
    const stream = client.session.openStream({
      priority: "interactive-terminal",
      compressible: false,
      metadata,
    });
    return wrapMuxStreamAsRecordsChannel(stream, () => client.close());
  } catch (error) {
    client.close();
    throw error;
  }
}
