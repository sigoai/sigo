import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import { os } from "@orpc/server";
import { RPCHandler } from "@orpc/server/bun-ws";

async function probeSocket() {
  const dir = await mkdtemp("/tmp/sigo-bun-");
  const path = join(dir, "rpc.sock");
  try {
    const rpc = new RPCHandler({ ping: os.handler(() => "pong") });
    const server = Bun.serve({
      unix: path,
      fetch(request, listener) {
        if (!listener.upgrade(request)) return new Response("Upgrade required", { status: 426 });
      },
      websocket: { message: rpc.message.bind(rpc), close: rpc.close.bind(rpc) },
    });
    try {
      const socket = new WebSocket(`ws+unix://${path}:/rpc`);
      try {
        const client = createORPCClient(new RPCLink({ websocket: socket }));
        assert.equal(await client.ping(undefined, { signal: AbortSignal.timeout(5000) }), "pong");
        console.log("PASS oRPC WebSocket over Unix socket");
      } finally {
        socket.close();
      }
    } finally {
      await server.stop(true);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function probeSecrets() {
  const entry = { service: "sh.sigo.bun-runtime-spike", name: randomUUID() };
  const value = randomUUID();
  await Bun.secrets.set({ ...entry, value });
  try {
    assert.equal(await Bun.secrets.get(entry), value);
  } finally {
    assert.equal(await Bun.secrets.delete(entry), true);
  }
  assert.equal(await Bun.secrets.get(entry), null);
  console.log("PASS Bun.secrets write, read, delete, verify absent");
}

switch (process.argv[2]) {
  case "socket":
    await probeSocket();
    break;
  case "secrets":
    await probeSecrets();
    break;
  default:
    throw new Error("Use socket or secrets.");
}
