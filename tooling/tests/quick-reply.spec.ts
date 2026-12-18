import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  inboxPreviewSchema,
  inboxReplyResultSchema,
  terminalInboxSchema,
  type InboxRequest,
} from "../../contexts/terminals/src/contract.ts";
import type { TestEnvironmentChannel } from "./environment-client.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  type TestDevice,
} from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

// SIGO-78 Quick reply against an isolated real core: the probe sets the terminal to raw mode and logs every received byte verbatim;
// state is driven by the test via a FIFO (without consuming terminal input). Asserts that probe bytes match Quick reply output byte-for-byte,
// Stale requests deliver zero bytes, inputs outside the allowlist are rejected, and handler metadata in stale responses only credits take control observed by Sigo.
// (The case where another device takes control via Relay and replies was removed along with the legacy observation stream, SIGO-295; the case where the Quick reply device is the handler is tested in the third request below.)

const PROBE = String.raw`
import base64, os, sys, threading, tty
ctl, log = sys.argv[1], sys.argv[2]
b = lambda text: base64.b64encode(text.encode()).decode()
def write(text):
    sys.stdout.write(text)
    sys.stdout.flush()
def control():
    while True:
        with open(ctl) as commands:
            for line in commands:
                command = line.strip()
                if command == 'b':
                    write('\r\n? 要继续推送吗？\r\n  1 推送\r\n  2 先等等\r\n')
                    write('\x1b]7501;state=blocked:kind=question:msg=' + b('要继续推送吗？') + '\x1b\\')
                elif command == 'i':
                    write('\x1b]7501;state=idle\x1b\\')
threading.Thread(target=control, daemon=True).start()
tty.setraw(0)
with open(log, 'ab', buffering=0) as out:
    while True:
        data = os.read(0, 1024)
        if not data: break
        out.write(data)
`;

test("快速回复逐字节送达当前请求；过期请求不送达并说明处理者；白名单外的输入被拒绝", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-quick-reply-");
  const environment = {
    PATH: process.env.PATH,
    HOME: root,
    HC_SOCKET: join(root, "hc.sock"),
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env: environment, cwd: root, encoding: "utf8", timeout: 15_000 });
  const ctl = join(root, "ctl");
  const log = join(root, "bytes.log");
  writeFileSync(join(root, "probe.py"), PROBE);
  writeFileSync(log, "");
  execFileSync("mkfifo", [ctl]);
  /** All bytes received by the probe so far (hex). */
  const received = () => readFileSync(log).toString("hex");
  let linked: LinkedEnvironment | undefined;
  let coreStarted = false;
  try {
    core("server", "start");
    coreStarted = true;
    const { address } = JSON.parse(
      core(
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        "probe",
        "python3",
        "-u",
        join(root, "probe.py"),
        ctl,
        log,
      ),
    ) as { address: string };
    const state = () =>
      (JSON.parse(core("get", address, "--json")) as { status: { state: string } | null }).status
        ?.state;
    linked = await startLinkedEnvironment({ browser, root, coreSocket: environment.HC_SOCKET });
    const target = linked.target;
    const phone = await createDevice();
    const phoneSession = await linked.trust(phone, { name: "Ada 的 iPhone", kind: "phone" });

    async function call(
      device: TestDevice,
      session: TestEnvironmentChannel,
      path: string,
      body: object,
    ) {
      const proof = await proveDevice(target, device, "inbox", session);
      return environmentRequest(target, path, { ...body, ...proof }, session);
    }
    /** Drive the probe into blocked, wait for it to appear in Inbox, and return this request's identity. */
    async function block(previous?: InboxRequest): Promise<InboxRequest> {
      writeFileSync(ctl, "b\n");
      let request: InboxRequest | null | undefined;
      await expect(async () => {
        const reply = await call(phone, phoneSession, "/api/inbox", {});
        expect(reply.status).toBe(200);
        const entry = terminalInboxSchema
          .parse(reply.body)
          .entries.find(({ reference }) => reference.terminalId === address);
        request = entry?.state === "needs_you" ? entry.request : undefined;
        expect(request).toBeTruthy();
        // The projection may still reflect the previous blocked state: wait until the new request's identity appears.
        expect(request!.blockedAt).not.toBe(previous?.blockedAt);
      }).toPass({ timeout: 20_000 });
      return request!;
    }
    async function settle(next: string) {
      writeFileSync(ctl, next === "idle" ? "i\n" : "b\n");
      await expect.poll(state, { timeout: 15_000 }).toBe(next);
    }
    const reply = async (request: InboxRequest, input: unknown) => {
      const result = await call(phone, phoneSession, "/api/inbox/reply", { request, input });
      return { status: result.status, body: result.body };
    };

    const first = await block();
    const coreId = first.reference.coreId;

    // preview: request is still current; returns trailing terminal lines and agent state.
    const preview = await call(phone, phoneSession, "/api/inbox/preview", { request: first });
    expect(preview.status).toBe(200);
    const shown = inboxPreviewSchema.parse(preview.body);
    expect(shown).toMatchObject({ status: "current", agent: { state: "needs_you" } });
    expect(shown.status === "current" && shown.tail).toEqual(
      expect.arrayContaining(["? 要继续推送吗？", "  1 推送", "  2 先等等"]),
    );

    // Inputs outside the allowlist: always 400, probe receives zero bytes.
    for (const input of [
      { kind: "key", key: "x" },
      { kind: "key", key: "0" },
      { kind: "key", key: "ctrl+c" },
      { kind: "key", key: "tab" },
      { kind: "text", text: "rm -rf /\u001b[A" },
      { kind: "text", text: "第一行\n第二行" },
      { kind: "text", text: "\u0003" },
      { kind: "text", text: "   " },
      { kind: "text", text: "a".repeat(1001) },
      { kind: "data", data: Buffer.from("1").toString("base64") },
      { kind: "key", key: "1", extra: true },
      { kind: "keys", keys: [] },
      { kind: "keys", keys: ["1", "ctrl+c"] },
      { kind: "keys", keys: Array.from({ length: 49 }, () => "1") },
    ]) {
      expect((await reply(first, input)).status, JSON.stringify(input)).toBe(400);
    }
    expect(received()).toBe("");

    // Current request: each send arrives byte-for-byte with matching key counts; reply includes updated state.
    const sends: [unknown, string][] = [
      [{ kind: "key", key: "2" }, "32"],
      [{ kind: "key", key: "enter" }, "0d"],
      [{ kind: "key", key: "esc" }, "1b"],
      [{ kind: "key", key: "9" }, "39"],
      [
        { kind: "text", text: "先等我在 Android 上测完" },
        Buffer.from("先等我在 Android 上测完\r").toString("hex"),
      ],
      // Several questions are answered in one request: a pick, Tab past a multiple choice, then submit (decision 0141).
      [{ kind: "keys", keys: ["1", "tab", "enter"] }, "31090d"],
    ];
    let expected = "";
    let latest = first;
    for (const [index, [input, bytes]] of sends.entries()) {
      if (index > 0) {
        await settle("idle");
        latest = await block(latest);
      }
      const result = await reply(latest, input);
      expect(result.status).toBe(200);
      expect(inboxReplyResultSchema.parse(result.body)).toEqual({
        status: "sent",
        agent: { state: "needs_you", title: "probe", since: latest.blockedAt },
      });
      expected += bytes;
      await expect.poll(received).toBe(expected);
      if (index === 0) {
        // First answer wins: a duplicate reply to the same request returns the recorded handler and sends no bytes.
        const duplicate = await reply(latest, { kind: "key", key: "1" });
        expect(duplicate.status).toBe(200);
        expect(inboxReplyResultSchema.parse(duplicate.body)).toMatchObject({
          status: "handled",
          handler: {
            holder: { kind: "device", name: "Ada 的 iPhone" },
            input: { kind: "key", key: "2" },
          },
        });
        expect(received()).toBe(expected);
      }
    }
    await settle("idle");

    // New request supersedes an unanswered old one: replying to the old request returns superseded and the probe receives no bytes.
    const unanswered = await block(latest);
    await settle("idle");
    const second = await block(unanswered);
    expect(second.blockedAt).not.toBe(unanswered.blockedAt);
    const superseded = await reply(unanswered, { kind: "key", key: "1" });
    expect(superseded.status).toBe(200);
    expect(inboxReplyResultSchema.parse(superseded.body)).toMatchObject({
      status: "superseded",
      agent: { state: "needs_you" },
    });
    expect(received()).toBe(expected);

    // Replied outside Sigo (direct `hc keys` input): does not match any handler, so handler is null ("Handled elsewhere").
    core("keys", address, "1");
    expected += "31";
    await expect.poll(received).toBe(expected);
    await settle("idle");
    const elsewhere = await reply(second, { kind: "text", text: "推送" });
    expect(elsewhere.status).toBe(200);
    expect(inboxReplyResultSchema.parse(elsewhere.body)).toEqual({
      status: "handled",
      agent: { state: "idle", title: "probe", since: expect.any(Number) },
      handler: null,
    });

    // Stale response after a Quick reply carries what was sent in that reply.
    const third = await block(second);
    expect((await reply(third, { kind: "key", key: "3" })).status).toBe(200);
    expected += "33";
    await expect.poll(received).toBe(expected);
    await settle("idle");
    expect(
      inboxReplyResultSchema.parse((await reply(third, { kind: "key", key: "1" })).body),
    ).toMatchObject({
      status: "handled",
      handler: {
        holder: { kind: "device", name: "Ada 的 iPhone" },
        input: { kind: "key", key: "3" },
      },
    });

    // Terminal ended: terminal_unavailable, nothing delivered.
    const fourth = await block(third);
    core("kill", address);
    await expect.poll(() => JSON.parse(core("get", address, "--json")).state).toBe("finished");
    const gone = await reply(fourth, { kind: "key", key: "1" });
    expect(gone.status).toBe(200);
    expect(inboxReplyResultSchema.parse(gone.body)).toMatchObject({
      status: "terminal_unavailable",
      agent: null,
    });
    expect(received()).toBe(expected);
    expect(coreId).toBeTruthy();
  } finally {
    try {
      await linked?.dispose();
    } finally {
      try {
        if (coreStarted) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
