import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { TunnelSocket, waitForTunnel } from "@sigo/relay-tunnel";
import { test, vi } from "vitest";

test("真实 WebSocket 发送前失效的请求不发帧，当前请求仍可发出", async () => {
  const server = createServer();
  const received: number[] = [];
  server.on("upgrade", (request, socket) => {
    const key = request.headers["sec-websocket-key"];
    assert.ok(key);
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.on("data", (data) => received.push(...data));
    socket.on("error", () => {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const controller = new AbortController();
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const tunnel = new TunnelSocket(socket, controller.signal);
  try {
    await waitForTunnel(socket, controller.signal);
    await assert.rejects(
      tunnel.send(new Uint8Array([1]), controller.signal, () => {
        throw new Error("连接已失效");
      }),
      /连接已失效/,
    );
    assert.deepEqual(received, []);
    await tunnel.send(new Uint8Array([2]), controller.signal);
    await vi.waitFor(() => assert.ok(received.length >= 7));
    assert.equal((received[0] ?? 0) & 0x0f, 2);
    assert.equal((received[1] ?? 0) & 0x7f, 1);
    assert.equal((received[6] ?? 0) ^ (received[2] ?? 0), 2);
  } finally {
    tunnel.close();
    server.closeAllConnections();
    server.close();
  }
});
