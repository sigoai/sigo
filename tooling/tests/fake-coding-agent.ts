// Scripted stand-in for `codex` in Playwright specs (ADR-0057). Production Host daemon has no
// scripted model, so specs that need a Bot to answer put this agent on the login shell's PATH:
// host runtime discovery finds it as a Ready Codex coding plan, a new Bot picks it automatically,
// and each Bot turn runs it. It reads the prompt of the turn on stdin, answers with the scripted Bot
// replies from `@sigo/bots` test support, and calls the tools of Sigo over the bridge of the thread.
//
// Run as `node fake-coding-agent.ts new|resumed <thread> kept|once` by the fake app-server (`fake-codex.ts`).
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createScriptedBotResponder,
  type DefaultBotResponderRequest,
} from "../../contexts/bots/src/testing/index.ts";
import { installFakeCodex } from "./fake-codex.ts";

type TranscriptMessage = DefaultBotResponderRequest["messages"][number];

/** Turn the prompt Host daemon sends a coding plan back into the transcript it was built from. */
export function parseCodingPlanPrompt(
  prompt: string,
): Omit<DefaultBotResponderRequest, "toolNames"> {
  let rest = prompt.trimEnd();
  let systemPrompt = "";
  const system = /^<system>\n([\s\S]*?)\n<\/system>(?:\n\n|$)/.exec(rest);
  if (system) {
    systemPrompt = system[1] ?? "";
    rest = rest.slice(system[0].length);
  }
  const messages: TranscriptMessage[] = [];
  const blocks = rest.split(/\n\n(?=\[(?:User|Assistant|ToolResult [^\]]*)\]: )/);
  for (const block of blocks) {
    const header = /^\[(User|Assistant|ToolResult ([^ \]]+) \(([^)]*)\))\]: ([\s\S]*)$/.exec(block);
    if (!header) continue;
    const text = header[4] ?? "";
    if (header[1] === "User") messages.push({ role: "user", text });
    else if (header[1] === "Assistant") messages.push({ role: "assistant", text });
    else {
      messages.push({
        role: "toolResult",
        text,
        ...(header[2] !== undefined && { toolName: header[2] }),
        ...(header[3] !== undefined && { toolCallId: header[3] }),
      });
    }
  }
  return { systemPrompt, messages };
}

/** One request to the bridge of the thread. `undefined` when it has none. */
async function askBridge(
  method: string,
  params: object,
): Promise<Record<string, unknown> | undefined> {
  const url = process.env["SIGO_MCP_URL"];
  const token = process.env["SIGO_MCP_TOKEN"];
  if (!url || !token) return undefined;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await response.json()) as { result?: Record<string, unknown> };
  return body.result;
}

async function offeredToolNames(): Promise<string[]> {
  const offered = await askBridge("tools/list", {});
  const tools = (offered?.["tools"] ?? []) as { name: string }[];
  return tools.map((tool) => tool.name);
}

async function callTool(name: string, args: object): Promise<string> {
  const answer = await askBridge("tools/call", { name, arguments: args });
  const content = (answer?.["content"] ?? []) as { text?: string }[];
  return content.map((part) => part.text ?? "").join("\n");
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function print(event: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

async function main([start, thread]: readonly string[]): Promise<void> {
  // The model keeps what it has read in the thread; a turn brings only what is new.
  const session = join(process.env["SIGO_SCRIPTED_SESSIONS"] ?? ".", `${thread}.txt`);
  const before = start === "resumed" ? `${readFileSync(session, "utf8")}\n\n` : "";
  const prompt = (await readStdin()).trimEnd();
  writeFileSync(session, before + prompt);
  const { systemPrompt, messages: read } = parseCodingPlanPrompt(before + prompt);
  const messages = [...read];
  const toolNames = await offeredToolNames();
  const respond = createScriptedBotResponder();
  const remember = (entry: string) => appendFileSync(session, `\n\n${entry}`);
  for (;;) {
    const step = respond({ systemPrompt, messages, toolNames });
    if (step.text) {
      const item = { type: "agentMessage", text: step.text };
      print({ method: "item/completed", params: { item } });
      remember(`[Assistant]: ${step.text}`);
      messages.push({ role: "assistant", text: step.text });
    }
    if (step.kind !== "tool_call") return;
    const toolCallId = step.id ?? `call_${Date.now().toString(36)}`;
    const text = await callTool(step.name, step.args);
    remember(`[ToolResult ${step.name} (${toolCallId})]: ${text}`);
    messages.push({ role: "toolResult", text, toolName: step.name, toolCallId });
  }
}

/**
 * Put the scripted coding agent on the login shell's PATH for a Host daemon whose HOME is `home`,
 * so its host runtime discovery reports Codex as Ready.
 */
export function installScriptedCodingAgent(home: string): void {
  const bin = join(home, "scripted-agent-bin");
  mkdirSync(bin, { recursive: true });
  const script = fileURLToPath(import.meta.url);
  installFakeCodex(
    bin,
    `SIGO_SCRIPTED_SESSIONS="$(dirname "$0")" exec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`,
  );
  // Each login shell reads one of these profiles.
  for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
    writeFileSync(join(home, profile), `export PATH="${bin}:$PATH"\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
