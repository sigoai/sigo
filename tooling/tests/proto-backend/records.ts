import { encodeOpenHeader } from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { openTestChannel, type EnvironmentTarget, type TestDevice } from "../environment-client.ts";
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

/**
 * Open a rev-7 terminal records channel over an established (or freshly dialed) Relay Noise NK
 * `Session` to the Rust Host daemon (`METHOD_TERMINAL_RECORDS`), returning `{ status: 401 }` if
 * the device is untrusted/revoked or the daemon resets the stream before `hello`.
 */
export async function openProtoDeviceRecords(
  target: EnvironmentTarget,
  device: TestDevice | null,
  session: Session | null,
): Promise<{ status: number; channel?: ProtoRecordsChannel }> {
  let dedicated: Session | undefined;
  let active = session;
  if (!active) {
    if (!device) return { status: 401 };
    const opened = await openTestChannel(target, device);
    if (opened.status.status !== "trusted") {
      opened.session.close();
      return { status: 401 };
    }
    dedicated = opened.session;
    active = opened.session;
  }

  try {
    const metadata = encodeOpenHeader({
      method: TERMINAL_RECORDS_MUX_METHOD,
      deadlineMs: 0,
      traceId: "",
    });
    const stream = active.openStream({
      priority: "interactive-terminal",
      compressible: false,
      metadata,
    });
    const channel = wrapMuxStreamAsRecordsChannel(stream, () => dedicated?.close());

    // Wait briefly for either the initial `hello` record (200) or immediate stream reset (401).
    const accepted = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        clearTimeout(timeout);
        resolve(ok);
      };
      const poll = setInterval(() => {
        if (channel.records.length > 0) done(true);
      }, 5);
      const timeout = setTimeout(() => done(channel.records.length > 0), 5_000);
      void channel.closed.then(() => done(channel.records.length > 0));
    });

    if (!accepted) {
      channel.close();
      return { status: 401 };
    }
    return { status: 200, channel };
  } catch {
    dedicated?.close();
    return { status: 401 };
  }
}
