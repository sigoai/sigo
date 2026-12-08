import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { CoreSessions } from "@sigo/environment/server";
import {
  quickReplyInputSchema,
  type InboxRequest,
  type TerminalControlEvent,
} from "@sigo/terminals/contract";
import { previewRequest, replyToRequest, TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test } from "vitest";

// Quick reply verification and sending tested against a core protocol stub (real core in tooling/tests/quick-reply.spec.ts):
// sends only when the request is still current, only allows allowlisted keys or pasted text, makes zero input calls when stale, and reports the handler.

const PHONE = { kind: "device", name: "Ada 的 iPhone" } as const;

class FakeCore {
  readonly server: Server;
  /** Received terminal.keys / terminal.send calls, in order. */
  readonly inputs: { method: string; params: unknown }[] = [];
  status: { state: string } | null = { state: "blocked" };
  statusMs = 5000;
  turn = 2;
  live = true;

  constructor() {
    this.server = createServer((socket) => {
      socket.on("error", () => {});
      createInterface({ input: socket }).on("line", (line) => {
        const { id, method, params } = JSON.parse(line);
        const reply = (result: unknown) =>
          socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
        if (method === "hello") reply({ core: { id: "core-1" }, generation: 1 });
        else if (method === "terminal.list") reply({ terminals: [this.terminal()] });
        else if (method === "terminal.read")
          reply({ text: "build ok\n\n? 要继续推送吗？\n  1 推送\n  2 先等等   \n\n" });
        else if (method === "terminal.keys" || method === "terminal.send") {
          this.inputs.push({ method, params });
          reply({ status: this.status?.state ?? null, turn: this.turn });
        }
      });
    });
  }

  terminal() {
    return {
      address: "t7",
      name: "probe",
      title: "",
      state: this.live ? "live" : "finished",
      reported: true,
      status: this.status,
      created_ms: 1000,
      status_ms: this.statusMs,
      turn: this.turn,
      parent: null,
      foreground: this.live ? { cwd: "/work" } : null,
    };
  }
}

let root: string | undefined;
let core: FakeCore | undefined;

afterEach(() => {
  core?.server.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function start() {
  root = mkdtempSync(join(tmpdir(), "sigo-quick-reply-"));
  const socket = join(root, "core.sock");
  core = new FakeCore();
  core.server.listen(socket);
  await once(core.server, "listening");
  const coreSessions = new CoreSessions([socket]);
  const control = new TerminalControl(coreSessions, "env-1");
  const context = { coreSessions, environmentId: "env-1", control };
  const request: InboxRequest = {
    reference: { environmentId: "env-1", coreId: "core-1", address: "t7" },
    createdAt: 1000,
    turn: 2,
    blockedAt: 5000,
  };
  return { core, control, context, request };
}

const signal = () => AbortSignal.timeout(5000);

test("preview 给出末尾非空行；reply 只发按键白名单与粘贴文本并记下处理者", async () => {
  const { core, control, context, request } = await start();
  await expect(previewRequest(context, request, signal())).resolves.toEqual({
    status: "current",
    tail: ["build ok", "? 要继续推送吗？", "  1 推送", "  2 先等等"],
    agent: { state: "blocked", title: "probe", since: 5000 },
  });

  for (const input of [
    { kind: "key", key: "2" },
    { kind: "key", key: "enter" },
    { kind: "key", key: "esc" },
    { kind: "text", text: "先等等" },
  ] as const)
    await expect(replyToRequest(context, request, input, PHONE, signal())).resolves.toEqual({
      status: "sent",
      agent: { state: "blocked", title: "probe", since: 5000 },
    });
  expect(core.inputs).toEqual([
    { method: "terminal.keys", params: { terminal: "t7", keys: ["2"] } },
    { method: "terminal.keys", params: { terminal: "t7", keys: ["enter"] } },
    { method: "terminal.keys", params: { terminal: "t7", keys: ["esc"] } },
    {
      method: "terminal.send",
      params: { terminal: "t7", text: "先等等", force: true, wait: false },
    },
  ]);
  expect(control.handlerSince(request.reference, request.blockedAt)).toMatchObject({
    holder: PHONE,
    input: { kind: "text", text: "先等等" },
  });
});

test("请求已处理或被替代：不发任何输入，处理者只认请求之后的 Sigo 记录", async () => {
  const { core, control, context, request } = await start();
  // First reply via Sigo (recorded after blockedAt), then agent goes idle.
  await replyToRequest(context, request, { kind: "key", key: "1" }, PHONE, signal());
  core.inputs.length = 0;
  core.status = { state: "idle" };
  core.statusMs = 9000;
  const handled = await replyToRequest(
    context,
    request,
    { kind: "key", key: "2" },
    PHONE,
    signal(),
  );
  expect(handled).toMatchObject({
    status: "handled",
    agent: { state: "idle", title: "probe", since: 9000 },
    handler: { holder: PHONE, input: { kind: "key", key: "1" } },
  });
  await expect(previewRequest(context, request, signal())).resolves.toEqual(handled);

  // New blocked turn: old request is superseded; records prior to the new request do not match, so handler is null ("handled elsewhere").
  core.status = { state: "blocked" };
  core.statusMs = Date.now() + 60_000;
  await expect(
    replyToRequest(context, request, { kind: "key", key: "2" }, PHONE, signal()),
  ).resolves.toMatchObject({ status: "superseded" });
  const next = { ...request, blockedAt: core.statusMs };
  core.status = { state: "idle" };
  await expect(
    replyToRequest(context, next, { kind: "key", key: "2" }, PHONE, signal()),
  ).resolves.toMatchObject({ status: "handled", handler: null });

  // Terminal finished: terminal_unavailable, records removed along with the terminal.
  core.live = false;
  await expect(
    replyToRequest(context, request, { kind: "key", key: "2" }, PHONE, signal()),
  ).resolves.toEqual({ status: "terminal_unavailable", agent: null, handler: expect.anything() });
  control.retainRecords([]);
  expect(control.handlerSince(request.reference, 0)).toBeNull();
  expect(core.inputs).toEqual([]);
});

test("按键白名单与单行文本之外的输入都被拒绝", () => {
  for (const key of ["1", "5", "9", "enter", "esc"])
    expect(quickReplyInputSchema.safeParse({ kind: "key", key }).success).toBe(true);
  for (const input of [
    { kind: "key", key: "0" },
    { kind: "key", key: "x" },
    { kind: "key", key: "ctrl+c" },
    { kind: "key", key: "tab" },
    { kind: "key", key: "up" },
    { kind: "key", key: "1", extra: true },
    { kind: "text", text: "" },
    { kind: "text", text: "  " },
    { kind: "text", text: "a\nb" },
    { kind: "text", text: "a\rb" },
    { kind: "text", text: "\u001b[A" },
    { kind: "text", text: "\u0003" },
    { kind: "text", text: "\u007f" },
    // C1: U+009B is single-byte CSI, U+0085 is NEL.
    { kind: "text", text: "a\u009b2J" },
    { kind: "text", text: "a\u0085b" },
    { kind: "text", text: "\u0080" },
    { kind: "text", text: "\u009f" },
    // Line / paragraph separators.
    { kind: "text", text: "a\u2028b" },
    { kind: "text", text: "a\u2029b" },
    // Bidi controls: embedding, override, isolate, and directional marks.
    { kind: "text", text: "a\u202eb" },
    { kind: "text", text: "a\u202ab" },
    { kind: "text", text: "a\u2066b" },
    { kind: "text", text: "a\u2069b" },
    { kind: "text", text: "a\u200fb" },
    { kind: "text", text: "a\u061cb" },
    { kind: "text", text: "a".repeat(1001) },
    { kind: "data", data: "MQ==" },
  ])
    expect({ input, accepted: quickReplyInputSchema.safeParse(input).success }).toEqual({
      input,
      accepted: false,
    });
  for (const text of ["先等我在 Android 上测完", "café ½ — “引号” 😀", "\u00a0不换行空格"])
    expect(quickReplyInputSchema.safeParse({ kind: "text", text }).success).toBe(true);
});

const COMPUTER = { kind: "computer" } as const;

/** Watch the request's terminal via an observing stream and return the latest control event received. */
function watchControl(control: TerminalControl, request: InboxRequest) {
  const events: TerminalControlEvent[] = [];
  const stop = control.watch(request.reference, "session-1", (event) => events.push(event));
  return {
    stop,
    last: () => events.at(-1)!,
  };
}

test("快速回复送不到时持有者不变：查看者仍看到上一个持有者，也不记新的处理者", async () => {
  const { core, control, request } = await start();
  // Local owner takes over first via quick reply (clients see "this computer").
  await expect(
    control.reply(request.reference, COMPUTER, { kind: "key", key: "1" }, signal()),
  ).resolves.toBe("sent");
  const viewer = watchControl(control, request);
  expect(viewer.last()).toMatchObject({ owner: "other", holder: COMPUTER });
  core.live = false;
  await expect(
    control.reply(request.reference, PHONE, { kind: "key", key: "1" }, signal()),
  ).resolves.toBe("unavailable");
  expect(viewer.last()).toMatchObject({ owner: "other", holder: COMPUTER });
  expect(control.handlerSince(request.reference, 0)).toMatchObject({ holder: COMPUTER });
  expect(core.inputs).toHaveLength(1);
  viewer.stop();
});

test("快速回复送达后才转为手机在操作", async () => {
  const { core, control, request } = await start();
  const viewer = watchControl(control, request);
  expect(viewer.last()).toMatchObject({ owner: "none" });
  await expect(
    control.reply(request.reference, PHONE, { kind: "key", key: "1" }, signal()),
  ).resolves.toBe("sent");
  expect(viewer.last()).toMatchObject({ owner: "other", holder: PHONE });
  expect(core.inputs).toHaveLength(1);
  viewer.stop();
});

test("接管失败时快速回复留下的持有仍在", async () => {
  const { core, control, request } = await start();
  await control.reply(request.reference, COMPUTER, { kind: "key", key: "1" }, signal());
  const viewer = watchControl(control, request);
  const { streamId, generation } = viewer.last();
  core.live = false;
  await expect(
    control.take("session-1", { streamId, generation }, { cols: 80, rows: 24 }, PHONE),
  ).resolves.toBe("unavailable");
  expect(viewer.last()).toMatchObject({ owner: "other", holder: COMPUTER });
  viewer.stop();
});
