import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { CoreIdentityChangedError, CoreRpcSession, encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import { expect, test } from "vitest";

// Explicit close for long-lived framed sessions and event subscriptions (SIGO-196 review F2 / SIGO-264):
// destroy the newly established socket immediately on identity mismatch; release resources immediately when caller closes a subscription channel or session, idempotently.

/** Minimal core supporting only framed hello / events.subscribe: tracks connections and unsubscribe CLOSE frames. */
async function fakeFramedCore() {
  const root = mkdtempSync("/tmp/hb-subscribe-close-");
  const path = join(root, "core.sock");
  const sockets = new Set<Socket>();
  let closedChannels = 0;
  let nextChannel = 1;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    let framed = false;
    let buffer: Buffer = Buffer.alloc(0);

    // Matches real hc: one frame per message on the control channel, newline-delimited on event channels.
    const sendFrame = (channel: number, payload: object) => {
      const json = JSON.stringify(payload);
      socket.write(
        encodeFrame(channel, FRAME_KIND.DATA, Buffer.from(channel === 0 ? json : `${json}\n`)),
      );
    };

    const handleRpc = (request: { id: number; method: string }) => {
      if (request.method === "hello") {
        framed = true;
        socket.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: request.id,
            result: { core: { id: "core-1" }, generation: 1, framed: true },
          }) + "\n",
        );
        return;
      }
      if (request.method === "events.subscribe") {
        const channel = nextChannel++;
        sendFrame(0, {
          jsonrpc: "2.0",
          id: request.id,
          result: { channel, seq: 0, terminals: [] },
        });
      }
    };

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length > 0) {
        if (!framed) {
          const nl = buffer.indexOf(0x0a);
          if (nl === -1) return;
          const line = buffer.subarray(0, nl).toString("utf8");
          buffer = buffer.subarray(nl + 1);
          handleRpc(JSON.parse(line) as { id: number; method: string });
        } else {
          if (buffer.length < 9) return;
          const kind = buffer.readUInt8(4);
          const length = buffer.readUInt32LE(5);
          if (buffer.length < 9 + length) return;
          const payload = buffer.subarray(9, 9 + length);
          buffer = buffer.subarray(9 + length);
          if (kind === FRAME_KIND.CLOSE) {
            closedChannels += 1;
          } else if (kind === FRAME_KIND.DATA) {
            handleRpc(JSON.parse(payload.toString("utf8")) as { id: number; method: string });
          }
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  return {
    path,
    sockets,
    closedChannels: () => closedChannels,
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("订阅事件通道后直接 close：发 CLOSE 帧释放通道，关闭会话释放 socket 且重复 close 安全", async () => {
  const core = await fakeFramedCore();
  const abort = new AbortController();
  try {
    const session = await CoreRpcSession.connect(core.path, {
      expectedCoreId: "core-1",
      signal: abort.signal,
    });
    const subscription = await session.subscribeEvents({ signal: abort.signal });
    expect(core.sockets.size).toBe(1);
    subscription.close();
    subscription.close();
    await expect.poll(() => core.closedChannels()).toBe(1);
    session.close();
    session.close();
    await expect.poll(() => core.sockets.size).toBe(0);
  } finally {
    abort.abort();
    await core.stop();
  }
});

test("core 身份不符时 CoreRpcSession.connect 立即关闭刚建立的 socket", async () => {
  const core = await fakeFramedCore();
  const abort = new AbortController();
  try {
    await expect(
      CoreRpcSession.connect(core.path, {
        expectedCoreId: "other-core",
        signal: abort.signal,
      }),
    ).rejects.toBeInstanceOf(CoreIdentityChangedError);
    await expect.poll(() => core.sockets.size).toBe(0);
  } finally {
    abort.abort();
    await core.stop();
  }
});
