import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConversationEntry } from "./contract.ts";
import { startBridgeFeed } from "./server/bridge-feed.ts";
import { runChatBridge } from "./server/chat-bridge.ts";

const FAKE_AGENT = fileURLToPath(new URL("../test/fixtures/fake-acp-agent.mjs", import.meta.url));
const agent = { app: "agy", name: "Antigravity", command: [process.execPath, FAKE_AGENT] };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A bridge on a terminal made of two pipes, as `sigo chat agy` runs on a core terminal. */
async function bridge() {
  const dir = await mkdtemp(join(tmpdir(), "sigo-bridge-"));
  const socketPath = join(dir, `${Math.floor(Math.random() * 1e6)}.sock`);
  const input = new PassThrough();
  const output = new PassThrough();
  let screen = "";
  output.on("data", (chunk: Buffer) => (screen += chunk.toString()));
  const exited = runChatBridge({ agent, socketPath, cwd: dir, input, output });
  cleanups.push(() => input.end());
  return { socketPath, input, exited, screen: () => screen };
}

async function feedOf(socketPath: string) {
  const received: ConversationEntry[] = [];
  const feed = await vi.waitFor(
    () => startBridgeFeed({ socketPath, latestCount: 50, onEntries: (e) => received.push(...e) }),
    { timeout: 5000 },
  );
  cleanups.push(() => feed.stop());
  return { feed, received };
}

const shape = (entries: readonly ConversationEntry[]) =>
  entries.map((entry) => ({
    kind: entry.kind,
    text: entry.text,
    ...("continues" in entry && entry.continues && { continues: true }),
  }));

describe("Chat bridge (S1, fake ACP agent)", () => {
  it("streams a message sent from Chat as the user turn, thinking and reply chunks", async () => {
    const b = await bridge();
    const { feed, received } = await feedOf(b.socketPath);
    expect(feed.opening.entries).toEqual([]);
    expect(feed.opening.conversationId).toMatch(/^fake-/);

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

  it("asks in the terminal before the agent edits, and passes the answer on", async () => {
    const b = await bridge();
    const { feed, received } = await feedOf(b.socketPath);
    await feed.send?.("please edit a file");
    await vi.waitFor(() => expect(b.screen()).toContain("Allow Write hello.txt? [y/N]"));
    b.input.write("y\n");
    await vi.waitFor(() =>
      expect(received.at(-1)).toMatchObject({ kind: "assistant", text: "Wrote it." }),
    );
  });

  it("starts a conversation of its own: two bridges never share one", async () => {
    const one = await feedOf((await bridge()).socketPath);
    const two = await feedOf((await bridge()).socketPath);
    expect(one.feed.opening.conversationId).not.toBe(two.feed.opening.conversationId);
  });
});
