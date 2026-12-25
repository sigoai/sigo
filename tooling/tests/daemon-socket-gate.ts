// Interposes a gate on a running Host daemon's local Unix socket, so a test can drop every local
// client's Secure channel for a chosen time while the Host daemon and its core keep running.
import { once } from "node:events";
import { chmodSync, renameSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";

export interface DaemonSocketGate {
  /** Closes current connections and refuses new ones until `reconnect()`. */
  disconnect(): void;
  reconnect(): void;
  /** Connections currently passing through the gate. */
  connections(): number;
  /** Every connection opened through the gate so far, also those that closed again. */
  accepted(): number;
  /**
   * Number of the oldest connection still open, counted from 1. Short connections, such as one that
   * a user action opens, come and go; this one changes only when the long-lived Secure channel
   * closes.
   */
  oldestConnection(): number | undefined;
  close(): Promise<void>;
}

/** Call after the Host daemon listens and before the client under test starts. */
export async function gateDaemonSocket(stateDir: string): Promise<DaemonSocketGate> {
  const publicPath = join(stateDir, "daemon.sock");
  const daemonPath = join(stateDir, "gated.sock");
  renameSync(publicPath, daemonPath);

  const clients = new Map<Socket, number>();
  let connected = true;
  let accepted = 0;
  const server = createServer((client) => {
    if (!connected) {
      client.destroy();
      return;
    }
    const daemon = createConnection(daemonPath);
    accepted += 1;
    clients.set(client, accepted);
    const drop = () => {
      clients.delete(client);
      client.destroy();
      daemon.destroy();
    };
    for (const socket of [client, daemon]) socket.once("close", drop).on("error", drop);
    client.pipe(daemon);
    daemon.pipe(client);
  });
  server.listen(publicPath);
  await once(server, "listening");
  chmodSync(publicPath, 0o600);

  const disconnect = () => {
    connected = false;
    for (const client of clients.keys()) client.destroy();
  };
  return {
    disconnect,
    reconnect: () => {
      connected = true;
    },
    connections: () => clients.size,
    accepted: () => accepted,
    oldestConnection: () => clients.values().next().value,
    async close() {
      disconnect();
      const closed = once(server, "close");
      server.close();
      await closed;
    },
  };
}
