// Run from the isolated Companion HOME as a stand-in for Claude's stream-json CLI.
import { createInterface } from "node:readline";
import { Readable } from "node:stream";

const SESSION_ID = "claude-e2e";

function print(value: unknown) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function main(origin: string, args: readonly string[]) {
  if (args.includes("--version")) {
    process.stdout.write("2.1.345\n");
    return;
  }
  if (args.includes("auth")) {
    print({ loggedIn: true });
    return;
  }
  if (!args.includes("--include-partial-messages")) {
    throw new Error("Claude was started without partial messages");
  }
  // One process takes all turns of a session, and it can start before the first message comes.
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const message = JSON.parse(line) as { type?: unknown };
    if (message.type !== "user") continue;
    print({ ...message, session_id: SESSION_ID, isReplay: true });
    await answer(origin);
  }
}

async function answer(origin: string) {
  const response = await fetch(new URL("/reply", origin));
  if (!response.ok || !response.body) throw new Error("Missing scripted Claude reply");
  const session_id = SESSION_ID;
  const id = "msg_e2e";
  const stream = (event: unknown) => print({ type: "stream_event", session_id, event });
  stream({ type: "message_start", message: { id } });
  stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });

  let text = "";
  const input = Readable.from(response.body);
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    const delta: unknown = JSON.parse(line);
    if (typeof delta !== "string") throw new Error("Expected a text chunk");
    text += delta;
    stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: delta } });
  }

  // Claude also returns a complete assistant block. It must not duplicate the streamed text.
  stream({ type: "content_block_stop", index: 0 });
  print({ type: "assistant", session_id, message: { id, content: [{ type: "text", text }] } });
  print({ type: "result", session_id, result: text, is_error: false, subtype: "success" });
}

const [origin, ...args] = process.argv.slice(2);
if (!origin) throw new Error("Expected the scripted reply origin");
await main(origin, args);
