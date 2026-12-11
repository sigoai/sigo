import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import {
  createNodeCliSubprocessPort,
  DISABLED_NATIVE_BRAIN_TOOLS,
  type CliSubprocessEvent,
} from "./cli-subprocess-port.ts";

// Captured with Claude Code 2.1.345 and `--output-format stream-json --include-partial-messages`.
// Session metadata, the temporary file path, and private thinking/input deltas are redacted.
const capture = readFileSync(
  new URL("./fixtures/claude-partial-messages.ndjson", import.meta.url),
  "utf8",
);

async function replayClaude(output: string): Promise<CliSubprocessEvent[]> {
  const port = createNodeCliSubprocessPort({
    launch: ({ args }) => {
      expect(args).toEqual([
        "--print",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--tools",
        "",
        "--disallowedTools",
        DISABLED_NATIVE_BRAIN_TOOLS.join(","),
        "--model",
        "claude-haiku-4-5",
        "--resume",
        "claude-fixture-session",
      ]);
      return {
        file: process.execPath,
        args: ["-e", "process.stdout.write(process.argv[1])", output],
        env: process.env,
        executable: "claude",
      };
    },
  });

  return Array.fromAsync(
    port.invoke({
      adapter: "claude-agent-sdk",
      mode: "delta",
      botId: "bot",
      compactionEpoch: 0,
      modelId: "claude-haiku-4-5",
      cliSessionId: "claude-fixture-session",
      messages: [{ entryId: "entry", role: "user", text: "Read the note." }],
      tools: [],
      disabledNativeTools: DISABLED_NATIVE_BRAIN_TOOLS,
    }),
  );
}

it("streams captured Claude text tokens and tool activity in order without replaying completed blocks", async () => {
  const events = await replayClaude(
    capture.replace('"thinking":""', '"thinking":"private-fixture"'),
  );
  expect(JSON.stringify(events)).not.toContain("private-fixture");
  expect(events).toMatchObject([
    { kind: "spawned", executable: "claude" },
    { kind: "thinking_started" },
    { kind: "text_delta", delta: "I'm" },
    { kind: "text_delta", delta: " going to read note.txt." },
    { kind: "tool_started", id: "toolu_fixture_2", name: "Read" },
    { kind: "tool_finished", id: "toolu_fixture_2", name: "Read" },
    { kind: "text_delta", delta: "The color in the file is **am" },
    { kind: "text_delta", delta: "ber**." },
    { kind: "text_delta", delta: " The file" },
    { kind: "text_delta", delta: " says:" },
    { kind: "text_delta", delta: ' "The fixture color is am' },
    { kind: "text_delta", delta: 'ber."' },
    { kind: "done", stopReason: "stop" },
  ]);
});

it("settles a truncated stream and closes the open tool activity without leaking wire JSON", async () => {
  const opening = capture.indexOf('"type":"content_block_start","index":2');
  const afterToolStart = capture.indexOf("\n", opening) + 1;
  const events = await replayClaude(
    capture.slice(0, afterToolStart) + '{"type":"stream_event","event":',
  );
  expect(events).toMatchObject([
    { kind: "spawned" },
    { kind: "thinking_started" },
    { kind: "text_delta", delta: "I'm" },
    { kind: "text_delta", delta: " going to read note.txt." },
    { kind: "tool_started", id: "toolu_fixture_2", name: "Read" },
    { kind: "tool_finished", id: "toolu_fixture_2", name: "Read" },
    { kind: "error", code: "process_error" },
  ]);
});

it("settles from the CLI result even when the message or block end events are missing", async () => {
  const output = capture
    .split("\n")
    .filter(
      (line) =>
        !line.includes('"type":"message_delta"') &&
        !line.includes('"type":"message_stop"') &&
        !line.includes('"type":"content_block_stop"'),
    )
    .join("\n");
  const events = await replayClaude(output);
  expect(events.at(-1)).toMatchObject({ kind: "done", stopReason: "stop" });
  expect(events.filter((event) => event.kind === "error")).toEqual([]);
});

it.each(["claude-agent-sdk", "codex-app-server"] as const)(
  "sends SIGINT to the isolated %s subprocess",
  async (adapter) => {
    const controller = new AbortController();
    const marker = "fixture ready";
    const wire =
      adapter === "claude-agent-sdk"
        ? capture.slice(0, capture.indexOf("\n", capture.indexOf('"type":"text_delta"')))
        : JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: marker } });
    const dir = mkdtempSync(join(tmpdir(), "sigo-cli-stop-"));
    const signalPath = join(dir, "signal");
    const port = createNodeCliSubprocessPort({
      launch: () => ({
        executable: "fixture",
        file: process.execPath,
        args: [
          "-e",
          `
          const save = (signal) => {
            require("node:fs").writeFileSync(process.argv[2], signal);
            process.stdout.write(process.argv[1], () => process.exit(0));
          };
          process.on("SIGINT", () => save("SIGINT"));
          process.on("SIGTERM", () => save("SIGTERM"));
          process.stdin.resume();
          console.log(process.argv[1]);
          setInterval(() => {}, 100);
        `,
          wire,
          signalPath,
        ],
        env: process.env,
      }),
    });
    const timer = setTimeout(() => controller.abort(), 2_000);
    try {
      const events = [];
      for await (const event of port.invoke({
        adapter,
        mode: "seed",
        botId: "bot",
        compactionEpoch: 0,
        modelId: "fixture",
        messages: [{ entryId: "entry", role: "user", text: "Start" }],
        tools: [],
        disabledNativeTools: DISABLED_NATIVE_BRAIN_TOOLS,
        signal: controller.signal,
      })) {
        events.push(event);
        if (event.kind === "text_delta") controller.abort();
      }
      expect(events).toContainEqual(expect.objectContaining({ kind: "text_delta" }));
      expect(readFileSync(signalPath, "utf8")).toBe("SIGINT");
      expect(events.filter((event) => event.kind === "text_delta")).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ kind: "error", code: "aborted" });
    } finally {
      clearTimeout(timer);
      controller.abort();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
