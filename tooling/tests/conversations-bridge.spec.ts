import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { openLoopbackConversationsChannel } from "./conversations-channel.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Chat bridge S1 on a real core (SIGO-498): `sigo chat agy` runs as a terminal's program, driving a fake ACP agent
// shimmed in as `agy`. Core must report the bridge itself as the terminal's foreground process, plus its OSC 7501
// status, so Host daemon finds the bridge's socket by pid, opens its conversation, and hands Chat's messages to it.

const FAKE_AGENT = fileURLToPath(
  new URL("../../contexts/conversations/test/fixtures/fake-acp-agent.mjs", import.meta.url),
);
const SIGO_CLI = fileURLToPath(new URL("../../apps/host-daemon/dist/main.js", import.meta.url));

interface CoreTerminal {
  foreground: { pid?: number } | null;
  status?: { app?: string; state?: string } | null;
}

test("Chat for a terminal running the Chat bridge opens its conversation and sends through it", async () => {
  test.setTimeout(120_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated real hc");
  const root = mkdtempSync("/tmp/sigo-chat-bridge-");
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
  const get = (address: string) => JSON.parse(core("get", address, "--json")) as CoreTerminal;
  let local: LocalEnvironment | undefined;
  let coreStarted = false;
  try {
    core("server", "start");
    coreStarted = true;
    // The bridge starts the shim by its path, as Host daemon passes the one host runtime discovery found, so a real
    // `agy` installed on this machine is never started.
    mkdirSync(join(root, "bin"));
    writeFileSync(
      join(root, "bin", "agy"),
      `#!/bin/sh\nexec '${process.execPath}' '${FAKE_AGENT}' "$@"\n`,
    );
    chmodSync(join(root, "bin", "agy"), 0o755);
    const { address } = JSON.parse(
      core(
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        "agy",
        process.execPath,
        SIGO_CLI,
        "chat",
        "agy",
        "--executable",
        join(root, "bin", "agy"),
        "--bridges",
        join(root, "state", "chat-bridges"),
      ),
    ) as { address: string };
    local = await startLocalEnvironment({ root, coreSocket: environment.HC_SOCKET });
    const owner = await local.owner();
    await expect.poll(() => get(address).status?.app, { timeout: 15_000 }).toBe("agy");

    // The bridge reports in like any agent, so its terminal shows in Inbox.
    type Inbox = {
      entries: {
        reference: { environmentId: string; coreId: string; address: string };
        state: string | null;
        kind: string | null;
        message: string | null;
        request: unknown;
      }[];
    };
    const inboxEntry = async () =>
      ((await (await owner("/api/inbox")).json()) as Inbox).entries.find(
        ({ reference }) => reference.address === address,
      );
    await expect.poll(inboxEntry, { timeout: 15_000 }).toBeTruthy();
    const reference = (await inboxEntry())!.reference;

    const opened = await openLoopbackConversationsChannel(local.origin, owner.cookie);
    const channel = opened.channel!;
    channel.send({ id: 1, op: "open", reference });
    await expect.poll(() => channel.frames[0]?.op, { timeout: 10_000 }).toBe("opened");
    expect(channel.frames[0]).toMatchObject({
      entries: [],
      conversationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });

    channel.send({ id: 1, op: "send", seq: 1, text: "hello bridge" });
    await expect
      .poll(() => channel.frames.some((frame) => frame.op === "sent"), { timeout: 10_000 })
      .toBe(true);
    const streamed = () =>
      channel.frames.flatMap((frame) => (frame.op === "entries" ? frame.entries : []));
    await expect.poll(() => streamed().length, { timeout: 10_000 }).toBe(6);
    expect(streamed().map((entry) => [entry.kind, "text" in entry && entry.text])).toEqual([
      ["user", "hello bridge"],
      ["thinking", "Reading "],
      ["thinking", "the prompt."],
      ["assistant", "You said: "],
      ["assistant", "hello bridge"],
      ["assistant", "."],
    ]);
    // Nothing was typed into the terminal for it: the bridge's own view shows the message as from Chat.
    await expect.poll(() => core("read", address), { timeout: 10_000 }).toContain("› hello bridge");

    // An edit waits on permission: Inbox shows Needs you with the question, Chat gets the options, and the first
    // Quick reply answers it; a second one, as from another device, finds it already handled and sends nothing.
    const question = "Allow Write hello.txt?";
    channel.send({ id: 1, op: "send", seq: 2, text: "please edit a file" });
    await expect
      .poll(
        async () => {
          const waiting = await inboxEntry();
          return [waiting?.state, waiting?.kind, waiting?.message];
        },
        { timeout: 15_000 },
      )
      .toEqual(["blocked", "permission", question]);
    expect(streamed()).toContainEqual(
      expect.objectContaining({
        kind: "permission",
        question,
        options: [
          { key: "1", text: "Allow" },
          { key: "2", text: "Deny" },
        ],
      }),
    );
    const blocked = (await inboxEntry())!.request;
    const first = await owner("/api/inbox/reply", {
      request: blocked,
      input: { kind: "key", key: "1" },
    });
    expect(await first.json()).toMatchObject({ status: "sent" });
    await expect
      .poll(
        () => streamed().some((entry) => entry.kind === "tool_result" && entry.status === "done"),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(readFileSync(join(root, "hello.txt"), "utf8")).toBe("hello\n");
    const late = await owner("/api/inbox/reply", {
      request: blocked,
      input: { kind: "key", key: "2" },
    });
    expect(await late.json()).toMatchObject({ status: "handled" });
    await expect
      .poll(async () => (await inboxEntry())?.state, { timeout: 10_000 })
      .not.toBe("blocked");
    channel.close();
  } finally {
    await local?.dispose();
    if (coreStarted) {
      try {
        core("server", "stop");
      } catch {
        // The core may already be gone.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
