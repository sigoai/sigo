import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConversationConfigOption, ConversationEntry } from "../../../contract.ts";
import { connectBridge } from "../../bridge-feed.ts";
import { bridgeAgent, bridgeAgentAt, type BridgeAgent } from "../../bridge-protocol.ts";
import { chatBridgeMain, runChatBridge } from "./chat-bridge.ts";

const FAKE_AGENT = fileURLToPath(
  new URL("../../../../test/fixtures/fake-acp-agent.mjs", import.meta.url),
);
const agent: BridgeAgent = {
  app: "agy",
  name: "Antigravity",
  command: [process.execPath, FAKE_AGENT],
  versions: {
    command: [process.execPath, FAKE_AGENT, "--version"],
    from: [1, 5, 0],
    below: [2, 0, 0],
  },
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A folder for the agent; it reports real paths (macOS keeps temp folders behind a symlink). */
const folder = async () => realpath(await mkdtemp(join(tmpdir(), "sigo-bridge-")));

/** A bridge on a terminal made of two pipes, as `sigo chat agy` runs on a core terminal. */
async function bridge(
  options: { dir?: string; conversationFile?: string; agent?: BridgeAgent } = {},
) {
  const dir = options.dir ?? (await folder());
  const socketPath = join(dir, `${Math.floor(Math.random() * 1e6)}.sock`);
  const input = new PassThrough();
  const output = new PassThrough();
  let screen = "";
  output.on("data", (chunk: Buffer) => (screen += chunk.toString()));
  const exited = runChatBridge({
    agent: options.agent ?? agent,
    socketPath,
    cwd: dir,
    input,
    output,
    ...(options.conversationFile && { conversationFile: options.conversationFile }),
  });
  cleanups.push(() => input.end());
  return { dir, socketPath, input, exited, screen: () => screen };
}

/** What Host daemon learns when it connects, once the bridge listens. */
const opening = (socketPath: string) =>
  vi.waitFor(() => connectBridge(socketPath), { timeout: 5000 });

async function feedOf(socketPath: string) {
  const received: ConversationEntry[] = [];
  const configs: (readonly ConversationConfigOption[])[] = [];
  const opened = await opening(socketPath);
  if (!opened.ok) throw new Error(`bridge unavailable: ${opened.reason}`);
  const feed = await opened.start({
    latestCount: 50,
    onEntries: (e) => received.push(...e),
    onConfig: (options) => configs.push(options),
  });
  cleanups.push(() => feed.stop());
  return { feed, received, configs };
}

/** The fake agent's settings, as Chat shows them, with these current values. */
const settings = (model: string, mode = "default"): ConversationConfigOption[] => [
  {
    id: "model",
    name: "Model",
    category: "model",
    value: model,
    choices: [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", description: "Faster" },
    ],
  },
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    value: mode,
    choices: [
      { value: "default", name: "Default" },
      { value: "plan", name: "Plan" },
    ],
  },
];

const shape = (entries: readonly ConversationEntry[]) =>
  entries.map((entry) =>
    entry.kind === "plan"
      ? { kind: entry.kind, replace: entry.replace, tasks: entry.tasks }
      : {
          kind: entry.kind,
          text: "text" in entry ? entry.text : undefined,
          ...("continues" in entry && entry.continues && { continues: true }),
        },
  );

describe("Chat bridge (S1, fake ACP agent)", () => {
  describe("starting the agent by path (ADR-0057)", () => {
    it("refuses to run without the agent's absolute path, never looking the command name up", async () => {
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      cleanups.push(() => stderr.mockRestore());
      expect(await chatBridgeMain(["agy"], tmpdir())).toBe(2);
      expect(await chatBridgeMain(["agy", "--executable", "agy"], tmpdir())).toBe(2);
      expect(String(stderr.mock.calls[0]?.[0])).toContain("sigo chat <agy> --executable <path>");
    });

    it("drives only the registry's bridge agents, by the app they report", async () => {
      expect(bridgeAgent("agy")).toEqual({
        app: "agy",
        name: "Antigravity",
        command: ["agy", "acp"],
        versions: { command: ["agy", "--version"], from: [1, 5, 0], below: [2, 0, 0] },
      });
      // Antigravity's own TUI and transcript agents are not bridge agents.
      expect(bridgeAgent("antigravity")).toBeUndefined();
      expect(bridgeAgent("claude-code")).toBeUndefined();
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      cleanups.push(() => stderr.mockRestore());
      expect(await chatBridgeMain(["codex", "--executable", "/bin/codex"], tmpdir())).toBe(2);
    });

    it("starts the agent and checks its version through the path host runtime discovery found", async () => {
      const dir = await folder();
      const shim = join(dir, "agy at path");
      const calls = join(dir, "calls.txt");
      await writeFile(
        shim,
        `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\nexec '${process.execPath}' '${FAKE_AGENT}' "$@"\n`,
      );
      await chmod(shim, 0o755);
      const agy = bridgeAgent("agy");
      if (!agy) throw new Error("Missing agy bridge agent");

      const b = await bridge({ dir, agent: bridgeAgentAt(agy, shim) });
      const { feed, received } = await feedOf(b.socketPath);
      await feed.send?.("hello");
      await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ text: "." }));
      expect(readFileSync(calls, "utf8").split("\n")).toEqual(["--version", "acp", ""]);
    });
  });

  it("streams a message sent from Chat as the user turn, thinking and reply chunks", async () => {
    const b = await bridge();
    const { feed, received } = await feedOf(b.socketPath);
    expect(feed.opening.entries).toEqual([]);
    expect(feed.opening.conversationId).toMatch(/^[0-9a-f-]{36}$/);

    expect(await feed.send?.("hello there")).toBe("sent");
    await vi.waitFor(() => expect(received).toHaveLength(6));
    expect(shape(received)).toEqual([
      { kind: "user", text: "hello there" },
      { kind: "thinking", text: "Reading " },
      { kind: "thinking", text: "the prompt.", continues: true },
      { kind: "assistant", text: "You said: " },
      { kind: "assistant", text: "hello there", continues: true },
      { kind: "assistant", text: ".", continues: true },
    ]);
    // The terminal view: a short header, the message from Chat, the reply, and status for Inbox.
    await vi.waitFor(() => expect(b.screen()).toContain("\x1b]7501;state=idle:app=agy\x1b\\"));
    expect(b.screen()).toContain("Antigravity");
    expect(b.screen()).toContain("› hello there");
    expect(b.screen()).toContain("You said: hello there.");
    expect(b.screen()).toContain("\x1b]7501;state=working:app=agy\x1b\\");
  });

  it("passes the agent's plan on whole each time it changes", async () => {
    const b = await bridge();
    const { feed, received } = await feedOf(b.socketPath);
    expect(await feed.send?.("make a plan")).toBe("sent");
    await vi.waitFor(() => expect(received).toHaveLength(4));
    const task = (key: string, text: string, status: string) => ({ key, text, status });
    expect(shape(received)).toEqual([
      { kind: "user", text: "make a plan" },
      {
        kind: "plan",
        replace: true,
        tasks: [task("1", "Read the code", "in_progress"), task("2", "Write the fix", "pending")],
      },
      {
        kind: "plan",
        replace: true,
        tasks: [task("1", "Read the code", "completed"), task("2", "Write the fix", "in_progress")],
      },
      { kind: "assistant", text: "Planned." },
    ]);
  });

  it("takes a message typed in the terminal too, and shows it in every open Chat", async () => {
    const b = await bridge();
    const first = await feedOf(b.socketPath);
    b.input.write("from the keyboard\n");
    await vi.waitFor(() => expect(first.received).toHaveLength(6));
    expect(first.received[0]).toMatchObject({ kind: "user", text: "from the keyboard" });
    // A Chat opened later gets the whole conversation so far.
    const second = await feedOf(b.socketPath);
    expect(shape(second.feed.opening.entries)).toEqual(shape(first.received));
  });

  it("shows an edit as a tool row, asks with the protocol's options and its change, and runs it once allowed", async () => {
    const b = await bridge();
    const { feed, received } = await feedOf(b.socketPath);
    await feed.send?.("please edit a file");
    await vi.waitFor(() =>
      expect(received.some((entry) => entry.kind === "permission")).toBe(true),
    );
    const path = join(b.dir, "hello.txt");
    expect(received.find((entry) => entry.kind === "tool_call")).toMatchObject({
      toolUseId: "tc1",
      tool: "edit",
      name: "write_file",
      text: "hello.txt",
      file: path,
    });
    expect(received.find((entry) => entry.kind === "permission")).toMatchObject({
      toolUseId: "tc1",
      question: "Allow Write hello.txt?",
      options: [
        { key: "1", text: "Allow" },
        { key: "2", text: "Deny" },
      ],
      hunks: [{ oldStart: 0, newStart: 1, lines: ["+hello"] }],
      added: 1,
      removed: 0,
    });
    // The terminal asks too, and reports it for Inbox: blocked on a permission, with the question.
    expect(b.screen()).toContain("Allow Write hello.txt?\n  1. Allow\n  2. Deny");
    const question = Buffer.from("Allow Write hello.txt?").toString("base64");
    expect(b.screen()).toContain(
      `\x1b]7501;state=blocked:kind=permission:msg=${question}:app=agy\x1b\\`,
    );
    expect(existsSync(path)).toBe(false);

    // One key answers, as Quick reply sends it: no Enter.
    b.input.write("1");
    await vi.waitFor(() =>
      expect(received.at(-1)).toMatchObject({ kind: "assistant", text: "Wrote it." }),
    );
    expect(received.find((entry) => entry.kind === "tool_result")).toMatchObject({
      toolUseId: "tc1",
      status: "done",
      hunks: [{ oldStart: 0, newStart: 1, lines: ["+hello"] }],
    });
    expect(readFileSync(path, "utf8")).toBe("hello\n");
    expect(b.screen().split("state=blocked").at(-1)).toContain("state=working");
  });

  it("ends a denied edit as failed, with nothing changed", async () => {
    const b = await bridge();
    const { feed, received } = await feedOf(b.socketPath);
    await feed.send?.("please edit a file");
    await vi.waitFor(() => expect(b.screen()).toContain("2. Deny"));
    b.input.write("2");
    await vi.waitFor(() =>
      expect(received.at(-1)).toMatchObject({ kind: "assistant", text: "Not allowed." }),
    );
    expect(received.find((entry) => entry.kind === "tool_result")).toMatchObject({
      toolUseId: "tc1",
      status: "failed",
      text: "Permission denied",
    });
    expect(existsSync(join(b.dir, "hello.txt"))).toBe(false);
  });

  it("starts a conversation of its own: two bridges never share one", async () => {
    const one = await feedOf((await bridge()).socketPath);
    const two = await feedOf((await bridge()).socketPath);
    expect(one.feed.opening.conversationId).not.toBe(two.feed.opening.conversationId);
  });

  it("never runs a second bridge on a conversation: a live one keeps it, one that is gone hands it over", async () => {
    const dir = await folder();
    const conversationFile = join(dir, "conversations", "c1.json");
    const first = await bridge({ dir, conversationFile });
    await feedOf(first.socketPath);
    const second = await bridge({ dir, conversationFile });
    expect(await second.exited).toBe(1);
    expect(second.screen()).toContain("This conversation is open in another terminal");
    first.input.end();
    expect(await first.exited).toBe(0);

    // A bridge that was killed leaves its claim behind, naming a process that is gone.
    await writeFile(
      `${conversationFile}.lock`,
      String(spawnSync(process.execPath, ["-e", ""]).pid),
    );
    const third = await bridge({ dir, conversationFile });
    await feedOf(third.socketPath);
    expect(third.screen()).not.toContain("open in another terminal");
  });

  describe("restore and failure (SIGO-500)", () => {
    it("reopens its own conversation after a rerun: the history replays and the conversation goes on", async () => {
      const dir = await folder();
      const conversationFile = join(dir, "conversations", "c1.json");
      const first = await bridge({ dir, conversationFile });
      const before = await feedOf(first.socketPath);
      await before.feed.send?.("remember this");
      await vi.waitFor(() => expect(before.received).toHaveLength(6));
      first.input.end();
      expect(await first.exited).toBe(0);

      const again = await bridge({ dir, conversationFile });
      const after = await feedOf(again.socketPath);
      expect(after.feed.opening.conversationId).toBe(before.feed.opening.conversationId);
      // `session/load` replays each turn as one user and one agent chunk.
      expect(shape(after.feed.opening.entries)).toEqual([
        { kind: "user", text: "remember this" },
        { kind: "assistant", text: "You said: remember this." },
      ]);
      expect(again.screen()).toContain("› remember this");
      await after.feed.send?.("and this");
      await vi.waitFor(() => expect(after.received.at(-1)).toMatchObject({ text: "." }));
    });

    it("opens only a conversation it created: without its own record it starts a new one", async () => {
      const dir = await folder();
      const mine = await feedOf(
        (await bridge({ dir, conversationFile: join(dir, "a.json") })).socketPath,
      );
      const other = await feedOf(
        (await bridge({ dir, conversationFile: join(dir, "b.json") })).socketPath,
      );
      expect(other.feed.opening.conversationId).not.toBe(mine.feed.opening.conversationId);
    });

    it("shows account errors as agent messages and failed requests as error rows, and keeps going", async () => {
      const b = await bridge();
      const { feed, received } = await feedOf(b.socketPath);
      await feed.send?.("verify me");
      await vi.waitFor(() =>
        expect(received.at(-1)).toMatchObject({ kind: "assistant", text: "Verification Required" }),
      );
      await feed.send?.("crash now");
      await vi.waitFor(() =>
        expect(received.at(-1)).toEqual({
          id: expect.stringMatching(/^error-/),
          kind: "notice",
          text: "Error",
          tone: "failed",
          detail: "Internal error",
          midTurn: true,
          at: expect.any(String),
        }),
      );
      await feed.send?.("still there?");
      await vi.waitFor(() =>
        expect(received.at(-1)).toMatchObject({ kind: "assistant", text: "." }),
      );
    });

    it("asks to sign in when the agent is signed out, and starts once it is", async () => {
      const signedOut = { ...agent, command: [process.execPath, FAKE_AGENT, "--signed-out"] };
      const b = await bridge({ agent: signedOut });
      await vi.waitFor(() => expect(b.screen()).toContain("Sign in to Antigravity"));
      expect(await opening(b.socketPath)).toEqual({ ok: false, reason: "agent_signed_out" });
      await writeFile(join(b.dir, "signed-in"), "");
      b.input.write("\n");
      const { feed } = await vi.waitFor(() => feedOf(b.socketPath), { timeout: 5000 });
      expect(feed.opening.conversationId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("says the agent could not start when it exits while starting, never that it is signed out", async () => {
      const crashing = { ...agent, command: [process.execPath, FAKE_AGENT, "--exit-on-new"] };
      const b = await bridge({ agent: crashing });
      expect(await b.exited).toBe(1);
      expect(b.screen()).toContain("Antigravity could not start");
      expect(b.screen()).not.toContain("Sign in");
    });

    it("makes Chat unavailable for an unsupported agent version, and the terminal keeps working", async () => {
      const old = {
        ...agent,
        versions: {
          ...agent.versions!,
          command: [process.execPath, FAKE_AGENT, "--version", "0.9.0"],
        },
      };
      const b = await bridge({ agent: old });
      expect(await opening(b.socketPath)).toEqual({
        ok: false,
        reason: "unsupported_agent_version",
      });
      expect(b.screen()).toContain("Antigravity 0.9.0");
      b.input.write("typed here\n");
      await vi.waitFor(() => expect(b.screen()).toContain("You said: typed here."));
    });
  });

  describe("Stop (SIGO-512)", () => {
    it("stops a turn from Chat: the agent ends it as cancelled, the partial reply stays, and Stopped ends it", async () => {
      const b = await bridge();
      const { feed, received } = await feedOf(b.socketPath);
      await feed.send?.("answer slowly");
      await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ text: "Working on it" }));
      expect(await feed.stopTurn?.()).toBe("stopped");
      expect(shape(received)).toEqual([
        { kind: "user", text: "answer slowly" },
        { kind: "thinking", text: "Thinking it over." },
        { kind: "assistant", text: "Working on it" },
        { kind: "notice", text: "Stopped" },
      ]);
      expect(received.at(-1)).toMatchObject({ tone: "stopped" });
      await vi.waitFor(() => expect(b.screen()).toMatch(/Working on it\nStopped\n[^]*state=idle/));
      // Nothing runs now, so Stop has nothing to do; the conversation goes on.
      expect(await feed.stopTurn?.()).toBe("stopped");
      await feed.send?.("go on");
      await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ text: "." }));
    });

    it("stops a turn from the terminal with Esc, and with Ctrl+C while a permission request waits", async () => {
      const b = await bridge();
      const { received } = await feedOf(b.socketPath);
      b.input.write("answer slowly\n");
      await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ text: "Working on it" }));
      b.input.write("\x1b");
      await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ text: "Stopped" }));

      b.input.write("please edit a file\n");
      await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ kind: "permission" }));
      b.input.write("\x03");
      await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ text: "Stopped" }));
      // The agent was told the request was cancelled, so it ran nothing.
      expect(existsSync(join(b.dir, "hello.txt"))).toBe(false);
      expect(received.find((entry) => entry.kind === "tool_result")).toMatchObject({
        status: "failed",
      });
    });
  });

  describe("/ commands (SIGO-512)", () => {
    it("offers the agent's commands once per name, and sends one as message text shown as a command", async () => {
      const b = await bridge();
      const { feed, received } = await feedOf(b.socketPath);
      await vi.waitFor(() =>
        expect(feed.commands?.()).toEqual([
          { name: "compact", description: "Compact the conversation" },
          { name: "review", description: "Review the changes", hint: "what to review" },
        ]),
      );
      // A command's turn may end without a reply; the next message still goes through.
      await feed.send?.("/compact");
      await feed.send?.("hi");
      await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ text: "." }));
      expect(shape(received.slice(0, 2))).toEqual([
        { kind: "command", text: "/compact" },
        { kind: "user", text: "hi" },
      ]);
      // A slash that names no command is an ordinary message.
      await feed.send?.("/etc is a folder");
      await vi.waitFor(() =>
        expect(received).toContainEqual(
          expect.objectContaining({ kind: "user", text: "/etc is a folder" }),
        ),
      );
    });
  });

  describe("settings (SIGO-512)", () => {
    it("shows the agent's settings and switches one, taking the full list the agent answers with", async () => {
      const b = await bridge();
      const { feed, configs } = await feedOf(b.socketPath);
      expect(feed.config?.()).toEqual(settings("gemini-4-neon"));
      expect(await feed.setConfig?.("model", "gemini-4-hydrogen")).toBe("set");
      expect(feed.config?.()).toEqual(settings("gemini-4-hydrogen"));
      expect(configs.at(-1)).toEqual(settings("gemini-4-hydrogen"));
      // A value the agent refuses changes nothing.
      expect(await feed.setConfig?.("model", "gemini-0")).toBe("failed");
      expect(feed.config?.()).toEqual(settings("gemini-4-hydrogen"));
      // Another terminal's conversation keeps its own settings.
      const other = await feedOf((await bridge()).socketPath);
      expect(other.feed.config?.()).toEqual(settings("gemini-4-neon"));
    });

    it("applies a conversation's settings again when a rerun reopens it with session/load", async () => {
      const dir = await folder();
      const conversationFile = join(dir, "conversations", "c1.json");
      const first = await bridge({ dir, conversationFile });
      const before = await feedOf(first.socketPath);
      expect(await before.feed.setConfig?.("mode", "plan")).toBe("set");
      first.input.end();
      await first.exited;

      // The agent starts over with its defaults; the bridge sets what was chosen in this conversation again.
      const again = await feedOf((await bridge({ dir, conversationFile })).socketPath);
      expect(again.feed.config?.()).toEqual(settings("gemini-4-neon", "plan"));
    });

    it("has no settings or commands when the agent reports none", async () => {
      const bare = { ...agent, command: [process.execPath, FAKE_AGENT, "--no-controls"] };
      const b = await bridge({ agent: bare });
      const { feed } = await feedOf(b.socketPath);
      await feed.send?.("hi");
      await vi.waitFor(() => expect(b.screen()).toContain("You said: hi."));
      expect(feed.config?.()).toEqual([]);
      expect(feed.commands?.()).toEqual([]);
    });
  });

  describe("images (SIGO-501)", () => {
    const image = Buffer.from("not decoded here");

    it("hands images to an agent that takes them, as image content with the message", async () => {
      const b = await bridge({
        agent: { ...agent, command: [process.execPath, FAKE_AGENT, "--images"] },
      });
      const { feed, received } = await feedOf(b.socketPath);
      expect(await feed.attachImage?.("image/png", image)).toEqual({ path: "[Image 1]" });
      expect(await feed.attachImage?.("image/webp", image)).toEqual({ path: "[Image 2]" });
      await feed.send?.("[Image 2] what is this?");
      await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ text: "." }));
      // Only the image the message names goes with it.
      expect(received.map((entry) => ("text" in entry ? entry.text : "")).join("")).toContain(
        "Saw image/webp of 16 bytes. You said: [Image 2] what is this?.",
      );
    });

    it("takes no images when the agent does not declare image input", async () => {
      const { feed } = await feedOf((await bridge()).socketPath);
      expect(feed.attachImage).toBeUndefined();
      expect(feed.refusesImages).toBe(true);
    });
  });
});
