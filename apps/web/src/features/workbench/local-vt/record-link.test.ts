import { MessageChannel as NodeMessageChannel } from "node:worker_threads";

import { expect, test } from "vitest";

import { openChannelPortTransport } from "../../environment/stream-channel-transports.ts";

function nextMessage(port: MessagePort) {
  return new Promise<unknown>((resolve) =>
    port.addEventListener("message", ({ data }: MessageEvent<unknown>) => resolve(data), {
      once: true,
    }),
  );
}

function fixture() {
  const channel = new NodeMessageChannel();
  // Node supplies the real MessagePort API in this JS DOM test.
  const peer = channel.port1 as unknown as MessagePort;
  const worker = channel.port2 as unknown as MessagePort;
  peer.start();
  const received: Uint8Array[] = [];
  let opens = 0;
  let closes = 0;
  const link = openChannelPortTransport(worker, {
    open: () => void opens++,
    message: (bytes) => void received.push(bytes),
    close: () => void closes++,
  });
  return { peer, link, received, opens: () => opens, closes: () => closes };
}

test("terminal record bytes stay on a single transferred stream and preserve message boundaries", async () => {
  const { peer, link, received, opens, closes } = fixture();
  expect(opens()).toBe(0);
  let request = nextMessage(peer);
  peer.postMessage({ kind: "head", status: 200, headers: {} }, []);
  await expect(request).resolves.toEqual({ kind: "pull" });
  expect(opens()).toBe(1);

  for (const bytes of [Uint8Array.of(1, 2), Uint8Array.of(3)]) {
    request = nextMessage(peer);
    peer.postMessage({ kind: "data", bytes: bytes.buffer }, [bytes.buffer]);
    await expect(request).resolves.toEqual({ kind: "pull" });
  }
  expect(received.map((bytes) => Array.from(bytes))).toEqual([[1, 2], [3]]);
  request = nextMessage(peer);
  link.send(Uint8Array.of(4, 5, 6));
  await expect(request).resolves.toEqual({ kind: "send", bytes: Uint8Array.of(4, 5, 6).buffer });

  request = nextMessage(peer);
  link.close();
  await expect(request).resolves.toEqual({ kind: "cancel" });
  link.close();
  expect(closes()).toBe(1);
  peer.close();
});

test("a rejected stream closes without opening the terminal connection", async () => {
  const { peer, opens, closes } = fixture();
  const request = nextMessage(peer);
  peer.postMessage({ kind: "head", status: 403, headers: {} }, []);
  await expect(request).resolves.toEqual({ kind: "cancel" });
  expect(opens()).toBe(0);
  expect(closes()).toBe(1);
  peer.close();
});
