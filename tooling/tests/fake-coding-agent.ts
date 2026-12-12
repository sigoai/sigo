// Scripted stand-in for `codex` in Playwright specs (ADR-0057). Production Host daemon has no
// scripted model, so specs that need a Bot to answer put this agent on the login shell's PATH:
// host runtime discovery finds it as a Ready Codex coding plan, a new Bot picks it automatically,
// and each Bot turn runs it like the real agent. It reads the prompt Host daemon writes on stdin,
// answers with the scripted Bot replies from `@sigo/bots` test support, and prints
// `codex exec --json` events (a Sigo tool call is a `tool_call` line, as the Bot brain expects).
//
// Run as `node fake-coding-agent.ts <codex args>` by the shim `installScriptedCodingAgent` writes.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createScriptedBotResponder,
  type DefaultBotResponderRequest,
} from "../../contexts/bots/src/testing/index.ts";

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

/** The Sigo tools offered this turn, read from the turn's MCP bridge; none when it has no bridge. */
async function offeredToolNames(): Promise<string[]> {
  const url = process.env["SIGO_MCP_URL"];
  const token = process.env["SIGO_MCP_TOKEN"];
  if (!url || !token) return [];
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const body: unknown = await response.json();
  const result =
    body && typeof body === "object" && "result" in body ? (body.result ?? undefined) : undefined;
  const tools = result && typeof result === "object" && "tools" in result ? result.tools : [];
  if (!Array.isArray(tools)) return [];
  return tools.flatMap((tool: unknown) =>
    tool && typeof tool === "object" && "name" in tool && typeof tool.name === "string"
      ? [tool.name]
      : [],
  );
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function print(event: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

async function main(args: readonly string[]): Promise<number> {
  if (args[0] === "--version") {
    process.stdout.write("codex 0.99.0\n");
    return 0;
  }
  if (args[0] === "login") return 0;
  if (args[0] !== "exec") return 2;
  const transcript = parseCodingPlanPrompt(await readStdin());
  const step = createScriptedBotResponder()({
    ...transcript,
    toolNames: await offeredToolNames(),
  });
  if (step.text)
    print({ type: "item.completed", item: { type: "agent_message", text: step.text } });
  if (step.kind === "tool_call") {
    print({
      type: "tool_call",
      id: step.id ?? `call_${Date.now().toString(36)}`,
      name: step.name,
      arguments: step.args,
    });
  }
  print({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
  return 0;
}

/**
 * Put the scripted coding agent on the login shell's PATH for a Host daemon whose HOME is `home`,
 * so its host runtime discovery reports Codex as Ready.
 */
export function installScriptedCodingAgent(home: string): void {
  const bin = join(home, "scripted-agent-bin");
  mkdirSync(bin, { recursive: true });
  const script = fileURLToPath(import.meta.url);
  const shim = join(bin, "codex");
  writeFileSync(
    shim,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`,
  );
  chmodSync(shim, 0o755);
  // Each login shell reads one of these profiles.
  for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
    writeFileSync(join(home, profile), `export PATH="${bin}:$PATH"\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
