import type { EnvironmentConnection, StreamChannel } from "./environment/connection.ts";
import { openObserveTunnel } from "./terminal-channel.ts";

// A message-framed channel (Chat, Files) through the Relay end-to-end encrypted tunnel, with the same observe proof as
// the terminal data channel, as the transport its multiplexed client reconnects on.

export interface ObserveTransportEvents {
  open(): void;
  message(bytes: Uint8Array): void;
  close(): void;
}

export interface ObserveTransport {
  send(bytes: Uint8Array): void;
  close(): void;
}

export async function openObserveTransport(
  environment: EnvironmentConnection,
  channel: Exclude<StreamChannel, "terminal">,
  events: ObserveTransportEvents,
): Promise<ObserveTransport> {
  const controller = new AbortController();
  const tunnel = await openObserveTunnel(environment, controller.signal, channel);
  let closed = false;
  const finish = (): void => {
    if (closed) return;
    closed = true;
    controller.abort();
    tunnel.close();
    events.close();
  };
  events.open();
  void (async () => {
    try {
      for await (const message of tunnel.body) {
        if (closed) return;
        events.message(message);
      }
    } catch {
      // Tunnel closed or interrupted: the client reconnects while it is in use.
    } finally {
      finish();
    }
  })();
  let sending = Promise.resolve();
  return {
    send(bytes) {
      if (closed) return;
      sending = sending.then(() => (closed ? undefined : tunnel.send(bytes))).catch(finish);
    },
    close: finish,
  };
}
