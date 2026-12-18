import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  FAKE_CLAUDE,
  FAKE_CLAUDE_SESSION_ID as SESSION_ID,
  openLoopbackConversationsChannel,
} from "./conversations-channel.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Chat view S1 (SIGO-490): an isolated real core runs a fake `claude` that writes the PID file and a scrubbed
// real-shape transcript, like Claude Code does. Chat must map foreground.pid -> sessionId -> transcript exactly,
// show the latest entries, stream appends without a refresh, and refuse anything it cannot map.

const FIXTURE = new URL(
  "../../contexts/conversations/test/fixtures/claude-real-shape.jsonl",
  import.meta.url,
);

interface CoreTerminal {
  address: string;
  foreground: { pid?: number } | null;
  status?: { app?: string } | null;
}

test("Chat for a Claude terminal shows the latest entries, streams appends, and refuses terminals it cannot map", async () => {
  test.setTimeout(240_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated real hc");
  const root = mkdtempSync("/tmp/sigo-chat-claude-");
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
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "fake-claude.py"), FAKE_CLAUDE);
    copyFileSync(FIXTURE, join(root, "fixture.jsonl"));
    const run = (...args: string[]) =>
      (
        JSON.parse(core("run", "--bg", "--no-parent", "--no-notify", ...args)) as {
          address: string;
        }
      ).address;
    // A single command, so core's foreground.pid is the program itself (ADR-0012).
    const claude = run(
      "--name",
      "claude",
      "python3",
      "-u",
      join(root, "bin", "fake-claude.py"),
      root,
      join(root, "fixture.jsonl"),
      SESSION_ID,
    );
    const plain = run("--name", "plain", "python3", "-c", "import time; time.sleep(600)");
    const fake = (name: string, ...extra: string[]) =>
      run(
        "--name",
        name,
        "python3",
        "-u",
        join(root, "bin", "fake-claude.py"),
        root,
        join(root, "fixture.jsonl"),
        SESSION_ID,
        ...extra,
      );
    // Another agent, and a Claude that has not written its PID file: both report status but have no mappable session.
    const codex = fake("codex", "codex");
    const unstarted = fake("unstarted", "claude-code", "no-pid-file");
    local = await startLocalEnvironment({ root, coreSocket: environment.HC_SOCKET });
    const owner = await local.owner();
    await expect.poll(() => get(claude).foreground?.pid, { timeout: 15_000 }).toBeGreaterThan(0);
    const inbox = (await (await owner("/api/inbox")).json()) as {
      entries: { reference: { environmentId: string; coreId: string; terminalId: string } }[];
      fallback:
        | { reference: { environmentId: string; coreId: string; terminalId: string } }[]
        | null;
    };
    await expect
      .poll(
        async () => {
          const body = (await (await owner("/api/inbox")).json()) as typeof inbox;
          return body.entries.some(({ reference }) => reference.terminalId === claude);
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    const refOf = async (address: string) => {
      const body = (await (await owner("/api/inbox")).json()) as typeof inbox;
      const found = [...body.entries, ...(body.fallback ?? [])].find(
        ({ reference }) => reference.terminalId === address,
      );
      return found!.reference;
    };

    // Same authorization as observing a terminal: no session, no channel.
    expect((await openLoopbackConversationsChannel(local.origin, undefined)).status).toBe(403);

    const opened = await openLoopbackConversationsChannel(local.origin, owner.cookie);
    expect(opened.status).toBe(200);
    const channel = opened.channel!;
    channel.send({ id: 1, op: "open", reference: await refOf(claude) });
    await expect.poll(() => channel.frames.length, { timeout: 10_000 }).toBe(1);
    const first = channel.frames[0]!;
    expect(first).toMatchObject({ id: 1, op: "opened", conversationId: SESSION_ID });
    if (first.op !== "opened") throw new Error("unreachable");
    // Counted independently from the fixture: messages, thinking, and every tool call with its result. The fixture's
    // first typed message follows the same record as its second, so Claude Code went back and dropped it (0119 §8).
    const count = (kind: string) => first.entries.filter((entry) => entry.kind === kind).length;
    expect(first.entries).toHaveLength(81);
    expect(["user", "assistant", "thinking", "tool_call", "tool_result"].map(count)).toEqual([
      1, 4, 20, 28, 28,
    ]);

    // The agent appends to its transcript; the open Chat receives it once, with no refresh.
    core("keys", claude, "a", "enter");
    await expect.poll(() => channel.frames.length, { timeout: 10_000 }).toBe(2);
    expect(channel.frames[1]).toEqual({
      id: 1,
      op: "entries",
      entries: [{ id: "appended-1", kind: "assistant", text: "appended reply" }],
    });

    // A terminal with no agent status never gets guessed a conversation.
    channel.send({ id: 2, op: "open", reference: { ...(await refOf(claude)), terminalId: plain } });
    await expect.poll(() => channel.frames.length, { timeout: 10_000 }).toBe(3);
    expect(channel.frames[2]).toEqual({ id: 2, op: "unavailable", reason: "not_agent_terminal" });

    for (const address of [codex, unstarted]) {
      await expect.poll(() => get(address).status?.app, { timeout: 15_000 }).toBeTruthy();
    }
    channel.send({ id: 3, op: "open", reference: { ...(await refOf(claude)), terminalId: codex } });
    await expect.poll(() => channel.frames.length, { timeout: 10_000 }).toBe(4);
    // A Codex started in default daemon mode holds no open rollout file, so Chat reports codex_daemon_mode.
    expect(channel.frames[3]).toEqual({ id: 3, op: "unavailable", reason: "codex_daemon_mode" });
    // Never guessed from the newest transcript on disk, even though one exists for this session.
    channel.send({
      id: 4,
      op: "open",
      reference: { ...(await refOf(claude)), terminalId: unstarted },
    });
    await expect.poll(() => channel.frames.length, { timeout: 10_000 }).toBe(5);
    // No session yet means no conversation yet: the subscription waits instead of opening a guess.
    expect(channel.frames[4]).toEqual({ id: 4, op: "not_started" });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(channel.frames).toHaveLength(5);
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

// Matrix Section 8 gap (SIGO-845): cancelling an in-flight image upload leaves no image in the
// transcript or on disk and keeps the Conversations channel open for live updates.
test("Cancelling an in-flight image upload via image_cancel leaves no image and keeps the channel open", async () => {
  test.setTimeout(180_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated real hc");
  const root = mkdtempSync("/tmp/sigo-chat-image-cancel-");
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
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "fake-claude.py"), FAKE_CLAUDE);
    copyFileSync(FIXTURE, join(root, "fixture.jsonl"));
    const claude = (
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "claude",
          "python3",
          "-u",
          join(root, "bin", "fake-claude.py"),
          root,
          join(root, "fixture.jsonl"),
          SESSION_ID,
        ),
      ) as { address: string }
    ).address;
    local = await startLocalEnvironment({ root, coreSocket: environment.HC_SOCKET });
    const owner = await local.owner();
    await expect.poll(() => get(claude).foreground?.pid, { timeout: 15_000 }).toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          const body = (await (await owner("/api/inbox")).json()) as {
            entries: { reference: { environmentId: string; coreId: string; terminalId: string } }[];
          };
          return body.entries.some(({ reference }) => reference.terminalId === claude);
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    const inbox = (await (await owner("/api/inbox")).json()) as {
      entries: { reference: { environmentId: string; coreId: string; terminalId: string } }[];
    };
    const reference = inbox.entries.find(
      (entry) => entry.reference.terminalId === claude,
    )!.reference;

    const opened = await openLoopbackConversationsChannel(local.origin, owner.cookie);
    expect(opened.status).toBe(200);
    const channel = opened.channel!;
    channel.send({ id: 1, op: "open", reference });
    await expect.poll(() => channel.frames.length, { timeout: 10_000 }).toBe(1);
    expect(channel.frames[0]).toMatchObject({ id: 1, op: "opened", conversationId: SESSION_ID });

    // Start uploading a valid PNG in two chunks, then cancel after the first chunk.
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    );
    const split = 24;
    channel.send({
      id: 1,
      op: "image",
      seq: 1,
      type: "image/png",
      total: png.byteLength,
      offset: 0,
      data: new Uint8Array(png.subarray(0, split)),
    });
    channel.send({ id: 1, op: "image_cancel", seq: 1 });
    // Trailing slice after cancellation is ignored silently without closing or erroring the channel.
    channel.send({
      id: 1,
      op: "image",
      seq: 1,
      type: "image/png",
      total: png.byteLength,
      offset: split,
      data: new Uint8Array(png.subarray(split)),
      last: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(
      channel.frames.some(
        (frame) => frame.op === "image_saved" || frame.op === "image_failed" || frame.op === "end",
      ),
    ).toBe(false);

    // No image file landed on disk and no image path entered the transcript.
    const staged = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) =>
      path.endsWith("sigo-chat.png"),
    );
    expect(staged).toEqual([]);
    const transcriptText = readFileSync(
      join(root, ".claude", "projects", "-work-app", `${SESSION_ID}.jsonl`),
      "utf8",
    );
    expect(transcriptText).not.toContain("sigo-chat.png");

    // The channel stays open and continues streaming live transcript appends.
    core("keys", claude, "a", "enter");
    await expect.poll(() => channel.frames.length, { timeout: 10_000 }).toBe(2);
    expect(channel.frames[1]).toEqual({
      id: 1,
      op: "entries",
      entries: [{ id: "appended-1", kind: "assistant", text: "appended reply" }],
    });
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
