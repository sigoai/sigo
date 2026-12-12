import { createServer, request, type IncomingMessage } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";

// Same-host reverse proxy for acceptance tests (SIGO-300): the page loads from the proxy origin, forwarding HTTP and WebSocket
// traffic to Host daemon as-is (rewriting Origin to Host daemon's address, since it only accepts local page origins). After `hold()`,
// downstream WebSocket bytes on the target path are buffered in the proxy and released in original order on `release()` -- held
// at the TCP layer without splitting frames, preserving order and content. Data channels run in a worker, invisible to Playwright
// WebSocket routing, so this proxy is used instead.

export interface HoldProxy {
  origin: string;
  hold(): void;
  release(): void;
  close(): Promise<void>;
}

export async function startHoldProxy(target: string, holdPath: string): Promise<HoldProxy> {
  const upstream = new URL(target);
  const port = Number(upstream.port);
  let holding = false;
  const gates = new Set<{ flush(): void }>();
  const sockets = new Set<Socket>();

  const rewrite = (incoming: IncomingMessage) => {
    const headers = { ...incoming.headers, host: upstream.host };
    if (headers.origin) headers.origin = upstream.origin;
    return headers;
  };

  const server = createServer((incoming, outgoing) => {
    const forward = request(
      {
        host: upstream.hostname,
        port,
        method: incoming.method,
        path: incoming.url,
        headers: rewrite(incoming),
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    forward.on("error", () => outgoing.destroy());
    incoming.pipe(forward);
  });

  server.on("upgrade", (incoming, client: Socket, head: Buffer) => {
    const backend = connect(port, upstream.hostname);
    sockets.add(client).add(backend);
    const lines = [`${incoming.method} ${incoming.url} HTTP/1.1`];
    for (const [name, value] of Object.entries(rewrite(incoming)))
      for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${item}`);
    backend.write(lines.join("\r\n") + "\r\n\r\n");
    if (head.length) backend.write(head);
    client.pipe(backend);
    const gated = new URL(incoming.url ?? "/", "http://proxy").pathname === holdPath;
    const held: Buffer[] = [];
    const gate = {
      flush() {
        for (const chunk of held.splice(0)) client.write(chunk);
      },
    };
    if (gated) gates.add(gate);
    backend.on("data", (chunk: Buffer) => {
      if (gated && holding) held.push(chunk);
      else client.write(chunk);
    });
    const end = () => {
      gates.delete(gate);
      client.destroy();
      backend.destroy();
    };
    backend.on("close", end).on("error", end);
    client.on("close", end).on("error", end);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${address.port}`,
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      for (const gate of gates) gate.flush();
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
