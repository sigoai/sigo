#!/usr/bin/env node
// A stand-in ACP agent (JSON-RPC over stdio, protocolVersion 1) for Chat bridge tests, modelled on `agy acp` as probed
// (docs/prototypes/chat-view/FINDINGS.md):
// - each prompt streams two thought chunks, then its reply in three message chunks;
// - a prompt containing "edit" first asks permission to write hello.txt in its folder, and writes it only when allowed;
// - "verify" answers with an account error as plain message text, and "crash" fails the request;
// - "slowly" streams a thought and the start of a reply, then waits for `session/cancel`; a cancelled turn (or a
//   cancelled permission request) ends with `stopReason: "cancelled"`, keeping what it said;
// - conversations are kept in its folder, so `session/load` in a later process replays them, one user and one agent
//   chunk per turn;
// - once a conversation opens it reports its commands, one name twice as agy does; "/compact" ends without a reply;
// - a conversation has two settings (model, mode) in `configOptions`, kept in memory only, so a later process starts
//   from the defaults; `session/set_config_option` answers with the full list, and refuses a value it does not offer;
// - `--no-controls` reports neither settings nor commands;
// - `--exit-on-new` exits instead of starting a conversation;
// - `--signed-out` refuses to start a conversation until a `signed-in` file exists in its folder;
// - `--images` declares image input, and a reply starts by naming the images the prompt carried;
// - `--version [v]` prints its version (default 1.5.27) and exits.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

if (process.argv[2] === "--version") {
  console.log(process.argv[3] ?? "1.5.27");
  process.exit(0);
}

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, body) =>
  send({ method: "session/update", params: { sessionId, update: body } });
const text = (sessionUpdate, value) => ({ sessionUpdate, content: { type: "text", text: value } });

const store = join(process.cwd(), ".fake-acp");
const turnsOf = (sessionId) => JSON.parse(readFileSync(join(store, `${sessionId}.json`), "utf8"));
const saveTurns = (sessionId, turns) => {
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, `${sessionId}.json`), JSON.stringify(turns));
};
const COMMANDS = [
  { name: "compact", description: "Compact the conversation" },
  { name: "review", description: "Review the changes", input: { hint: "what to review" } },
  { name: "compact", description: "Compact the conversation (again)" },
];
const controls = !process.argv.includes("--no-controls");
const reportCommands = (sessionId) =>
  controls &&
  update(sessionId, { sessionUpdate: "available_commands_update", availableCommands: COMMANDS });

const CHOICES = {
  model: [
    { value: "gemini-4-neon", name: "Gemini 4 Neon" },
    { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", description: "Faster" },
  ],
  mode: [
    { value: "default", name: "Default" },
    { value: "plan", name: "Plan" },
  ],
};
const settings = new Map();
const settingsOf = (sessionId) =>
  settings.get(sessionId) ?? { model: "gemini-4-neon", mode: "default" };
const configOptions = (sessionId) =>
  controls
    ? {
        configOptions: Object.entries(CHOICES).map(([id, options]) => ({
          id,
          name: id === "model" ? "Model" : "Mode",
          category: id,
          type: "select",
          currentValue: settingsOf(sessionId)[id],
          options,
        })),
      }
    : {};

const signedOut = () =>
  process.argv.includes("--signed-out") && !existsSync(join(process.cwd(), "signed-in"));

/** Sessions told to cancel their turn, and what ends a turn waiting for that. */
const cancelled = new Set();
const waitingTurns = new Map();

let nextRequest = 1000;
const waiting = new Map();
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextRequest++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

async function edit(sessionId) {
  const path = join(process.cwd(), "hello.txt");
  const toolCall = {
    toolCallId: "tc1",
    name: "write_file",
    kind: "edit",
    title: "Write hello.txt",
    status: "pending",
    locations: [{ path }],
    rawInput: { path, content: "hello\n" },
    content: [{ type: "diff", path, newText: "hello\n" }],
  };
  update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
  const answer = await ask("session/request_permission", {
    sessionId,
    toolCall,
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  });
  const allowed = answer?.outcome?.outcome === "selected" && answer.outcome.optionId === "allow";
  if (answer?.outcome?.outcome === "cancelled") cancelled.add(sessionId);
  if (allowed) {
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc1",
      status: "in_progress",
    });
    writeFileSync(path, "hello\n");
  }
  update(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "tc1",
    status: allowed ? "completed" : "failed",
    ...(!allowed && {
      content: [{ type: "content", content: { type: "text", text: "Permission denied" } }],
    }),
  });
  if (cancelled.has(sessionId)) return "";
  const reply = allowed ? "Wrote it." : "Not allowed.";
  update(sessionId, text("agent_message_chunk", reply));
  return reply;
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.id !== undefined && message.method === undefined) {
    waiting.get(message.id)?.(message.result);
    return;
  }
  const { id, method, params } = message;
  if (method === "session/cancel") {
    cancelled.add(params.sessionId);
    waitingTurns.get(params.sessionId)?.();
    return;
  }
  if (method === "initialize") {
    const promptCapabilities = { image: process.argv.includes("--images") };
    send({
      id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities } },
    });
  } else if ((method === "session/new" || method === "session/load") && signedOut()) {
    send({ id, error: { code: -32000, message: "Authentication required" } });
  } else if (method === "session/new" && process.argv.includes("--exit-on-new")) {
    process.exit(1);
  } else if (method === "session/new") {
    const sessionId = randomUUID();
    saveTurns(sessionId, []);
    send({ id, result: { sessionId, ...configOptions(sessionId) } });
    reportCommands(sessionId);
  } else if (method === "session/load") {
    const { sessionId } = params;
    if (!existsSync(join(store, `${sessionId}.json`))) {
      send({ id, error: { code: -32002, message: "Session not found" } });
      return;
    }
    for (const turn of turnsOf(sessionId)) {
      update(sessionId, text("user_message_chunk", turn.user));
      update(sessionId, text("agent_message_chunk", turn.agent));
    }
    send({ id, result: configOptions(sessionId) });
    reportCommands(sessionId);
  } else if (method === "session/set_config_option") {
    const { sessionId, configId, value } = params;
    if (!CHOICES[configId]?.some((choice) => choice.value === value)) {
      send({ id, error: { code: -32602, message: "Invalid params" } });
      return;
    }
    settings.set(sessionId, { ...settingsOf(sessionId), [configId]: value });
    send({ id, result: configOptions(sessionId) });
  } else if (method === "session/prompt") {
    const { sessionId } = params;
    const said = params.prompt.map((part) => part.text ?? "").join("");
    if (said.includes("crash")) {
      send({ id, error: { code: -32603, message: "Internal error" } });
      return;
    }
    let reply;
    if (said.startsWith("/compact")) reply = "";
    else if (said.includes("edit")) reply = await edit(sessionId);
    else if (said.includes("slowly")) {
      update(sessionId, text("agent_thought_chunk", "Thinking it over."));
      reply = "Working on it";
      update(sessionId, text("agent_message_chunk", reply));
      await new Promise((resolve) => waitingTurns.set(sessionId, resolve));
      waitingTurns.delete(sessionId);
    } else if (said.includes("make a plan")) {
      // The whole plan each time, as the protocol sends it (agentclientprotocol.com/protocol/agent-plan).
      const entries = (statuses) =>
        ["Read the code", "Write the fix"].map((content, index) => ({
          content,
          priority: "high",
          status: statuses[index],
        }));
      update(sessionId, { sessionUpdate: "plan", entries: entries(["in_progress", "pending"]) });
      update(sessionId, { sessionUpdate: "plan", entries: entries(["completed", "in_progress"]) });
      reply = "Planned.";
      update(sessionId, text("agent_message_chunk", reply));
    } else if (said.includes("verify")) {
      reply = "Verification Required";
      update(sessionId, text("agent_message_chunk", reply));
    } else {
      update(sessionId, text("agent_thought_chunk", "Reading "));
      update(sessionId, text("agent_thought_chunk", "the prompt."));
      const images = params.prompt
        .filter((part) => part.type === "image")
        .map((part) => `${part.mimeType} of ${Buffer.from(part.data, "base64").length} bytes`);
      const saw = images.length > 0 ? `Saw ${images.join(", ")}. ` : "";
      for (const part of [saw, "You said: ", said, "."].filter(Boolean))
        update(sessionId, text("agent_message_chunk", part));
      reply = `${saw}You said: ${said}.`;
    }
    saveTurns(sessionId, [...turnsOf(sessionId), { user: said, agent: reply }]);
    send({ id, result: { stopReason: cancelled.delete(sessionId) ? "cancelled" : "end_turn" } });
  } else {
    send({ id, error: { code: -32601, message: `unknown method ${method}` } });
  }
});
