import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalOwnerAuth } from "@sigo/access/server";
import { afterEach, expect, test } from "vitest";

import {
  CompanionClient,
  CompanionUnavailable,
  findServingCompanion,
} from "../src/companion-client.ts";

// Desktop main process forwards to Companion over loopback (ADR-0014). Here we spin up a minimal
// "Companion" with real LocalOwnerAuth: `/api/local/session` redeems tokens, `/api/echo` only
// accepts the Local owner cookie, and `/api/stream` is an open-ended stream. Assertions check the
// responses seen by the forwarder and connections seen by the server, without reading client internals.

interface FakeCompanion {
  server: Server;
  origin: string;
  /** Session value for each authenticated request (in arrival order). */
  sessions: string[];
  /** Number of times stream request connections closed. */
  streamsClosed: number;
}

/** Single-instance lock holder reported by the fake Companion (CLI sigo). */
const HOLDER = { host: "cli", pid: 4242, startedAt: 1_700_000_000_000 };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
});

function stateDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "sigo-companion-client-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Start a Companion instance on `port` (0 for OS-assigned): writes fresh credentials to the state directory and invalidates old sessions. */
async function startFake(directory: string, port = 0): Promise<FakeCompanion> {
  const auth = new LocalOwnerAuth(directory);
  const fake: FakeCompanion = {
    server: createServer((request, response) => {
      if (request.url === "/api/local/session") {
        let body = "";
        request.setEncoding("utf8");
        request.on("data", (chunk: string) => (body += chunk));
        request.on("end", () => {
          const token: unknown = JSON.parse(body).token;
          const session = auth.redeem(token);
          if (!session) return response.writeHead(403).end();
          response.writeHead(200, { "Set-Cookie": auth.setCookie(session) }).end("{}");
        });
        return;
      }
      const session = auth.session(request.headers.cookie);
      if (!session || request.headers.origin !== fake.origin) {
        request.resume();
        response.writeHead(403, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ error: "local_owner_required" }));
      }
      fake.sessions.push(session);
      if (request.url === "/api/companion") {
        request.resume();
        response.writeHead(200, { "Content-Type": "application/json" });
        return response.end(JSON.stringify(HOLDER));
      }
      if (request.url === "/api/stream") {
        response.writeHead(200, { "Content-Type": "application/x-ndjson" });
        response.write("first\n");
        response.once("close", () => fake.streamsClosed++);
        return;
      }
      request.pipe(response);
    }),
    origin: "",
    sessions: [],
    streamsClosed: 0,
  };
  fake.server.listen(port, "127.0.0.1");
  await once(fake.server, "listening");
  const address = fake.server.address();
  if (!address || typeof address === "string") throw new Error("没有监听地址。");
  fake.origin = `http://127.0.0.1:${address.port}`;
  auth.publish(new URL(fake.origin));
  cleanups.push(() => fake.server.close());
  return fake;
}

async function stopFake(fake: FakeCompanion) {
  fake.server.closeAllConnections();
  fake.server.close();
  await once(fake.server, "close");
}

function echo(client: ReturnType<CompanionClient["session"]>, text: string) {
  return client.fetch({
    method: "POST",
    path: "/api/echo",
    contentType: "text/plain",
    body: new TextEncoder().encode(text),
    signal: AbortSignal.timeout(5_000),
  });
}

test("每个会话各兑换一次本机主人 cookie，之后的请求复用它", async () => {
  const directory = stateDirectory();
  const fake = await startFake(directory);
  const client = new CompanionClient({ stateDirectory: directory });
  const window = client.session();
  const host = client.session();
  for (const [session, text] of [
    [window, "a"],
    [window, "b"],
    [host, "c"],
  ] as const) {
    const reply = await echo(session, text);
    expect({ status: reply.status, body: await reply.text() }).toEqual({ status: 200, body: text });
  }
  const [first, second, third] = fake.sessions;
  expect(first).toBe(second);
  expect(third).not.toBe(first);
});

test("Companion 换了端口重启：旧端口连接被拒，换新凭据重新兑换后送达", async () => {
  const directory = stateDirectory();
  const before = await startFake(directory);
  const client = new CompanionClient({ stateDirectory: directory });
  const window = client.session();
  expect((await echo(window, "x")).status).toBe(200);
  await stopFake(before);
  const after = await startFake(directory);
  const reply = await echo(window, "y");
  expect({ status: reply.status, body: await reply.text() }).toEqual({ status: 200, body: "y" });
  expect(after.sessions).toHaveLength(1);
});

test("Companion 在同一端口重启：旧 cookie 403 local_owner_required，重新兑换后送达一次", async () => {
  const directory = stateDirectory();
  const before = await startFake(directory);
  const port = Number(new URL(before.origin).port);
  const client = new CompanionClient({ stateDirectory: directory });
  const window = client.session();
  expect((await echo(window, "x")).status).toBe(200);
  await stopFake(before);
  const after = await startFake(directory, port);
  const reply = await echo(window, "y");
  expect({ status: reply.status, body: await reply.text() }).toEqual({ status: 200, body: "y" });
  expect(after.sessions).toHaveLength(1);
});

test("调用方取消回复流体：loopback 连接断开，服务端的流随之结束", async () => {
  const directory = stateDirectory();
  const fake = await startFake(directory);
  const window = new CompanionClient({ stateDirectory: directory }).session();
  const reply = await window.fetch({
    method: "POST",
    path: "/api/stream",
    signal: new AbortController().signal,
  });
  const reader = reply.body!.pipeThrough(new TextDecoderStream()).getReader();
  expect((await reader.read()).value).toBe("first\n");
  await reader.cancel();
  await expect.poll(() => fake.streamsClosed).toBe(1);
});

test("等不到 Companion 或没有凭据：按不可用失败，不发请求", async () => {
  const directory = stateDirectory();
  const missing = new CompanionClient({ stateDirectory: directory }).session();
  await expect(echo(missing, "x")).rejects.toBeInstanceOf(CompanionUnavailable);
  const waiting = new CompanionClient({
    stateDirectory: directory,
    whenServing: (signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      ),
  }).session();
  const pending = waiting.fetch({
    method: "POST",
    path: "/api/echo",
    signal: AbortSignal.timeout(50),
  });
  await expect(pending).rejects.toThrow("timeout");
});

test("启动前确认状态目录上已有 Companion 在服务：凭本机凭据问到它的持有者；没有凭据或连不上都算没有", async () => {
  const directory = stateDirectory();
  const signal = () => AbortSignal.timeout(5_000);
  expect(await findServingCompanion(directory, signal())).toBeUndefined();
  const fake = await startFake(directory);
  expect(await findServingCompanion(directory, signal())).toEqual(HOLDER);
  // Credentials file still lingers after stopping (left over from the previous run): unreachable, so still treat as none.
  await stopFake(fake);
  expect(await findServingCompanion(directory, signal())).toBeUndefined();
});
