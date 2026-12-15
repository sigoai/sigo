import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createBotToolPackRegistry,
  defineBotTool,
  defineBotToolPack,
  type BrainStreamEvent,
} from "@sigo/bot-tooling";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createPiBrainAdapter } from "./adapter.ts";
import {
  createBrainProviderRegistry,
  type BrainQuotaExhaustedEvent,
} from "./brain-provider-registry.ts";
import { buildCliArgs } from "./cli-subprocess-format.ts";
import {
  createNodeCliSubprocessPort,
  DISABLED_NATIVE_BRAIN_TOOLS,
  type CliSubprocessEvent,
  type CliSubprocessPort,
  type CliSubprocessRequest,
  type NodeCliSubprocessPortOptions,
  type SubscriptionCliAdapterKind,
} from "./cli-subprocess-port.ts";

/** Start each adapter's fake CLI script directly, adding Sigo's brain-turn variables to this process's environment. */
function launchFakes(
  scripts: Partial<Record<SubscriptionCliAdapterKind, string>>,
): NodeCliSubprocessPortOptions["launch"] {
  return ({ adapter, args, env }) => {
    const file = scripts[adapter];
    if (!file) throw new Error(`No fake CLI for ${adapter}`);
    return { file, args, env: { ...process.env, ...env }, executable: file };
  };
}

describe("personal subscription CLI brain providers & multi-provider registry", () => {
  const dirs: string[] = [];
  const servers: Server[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeToolPacks() {
    const executed: string[] = [];
    const registry = createBotToolPackRegistry();
    registry.register(
      defineBotToolPack({
        name: "core",
        tools: [
          defineBotTool({
            name: "bot_note_status",
            description: "Record a short Bot status note.",
            effect: "own_write",
            inputSchema: z.object({ note: z.string() }),
            async execute(input) {
              executed.push(input.note);
              return { kind: "result", text: `Recorded note: ${input.note}` };
            },
          }),
        ],
      }),
    );
    return { registry, executed };
  }

  it("disables native shell/file tools, exposes only BotToolPack, streams deltas within an epoch, and re-seeds on compaction or restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-cli-brain-"));
    dirs.push(dir);
    const engineDbPath = join(dir, "pi-engine.sqlite");

    const requests: CliSubprocessRequest[] = [];
    const closedSessions: Array<{ adapter: string; cliSessionId: string }> = [];
    let sessionSeq = 0;

    const fakeSubprocess: CliSubprocessPort = {
      async *invoke(request): AsyncIterable<CliSubprocessEvent> {
        requests.push(request);
        let cliSessionId = request.cliSessionId;
        if (request.mode === "seed" || !cliSessionId) {
          sessionSeq += 1;
          cliSessionId = `${request.adapter}_sess_${sessionSeq}`;
          yield { kind: "session", cliSessionId };
        }

        const last = request.messages[request.messages.length - 1];
        if (last?.role === "user" && last.text.includes("RECORD_NOTE")) {
          yield {
            kind: "tool_call",
            id: "call_note_1",
            name: "bot_note_status",
            arguments: { note: "delta-ok" },
          };
          yield { kind: "done", cliSessionId, stopReason: "toolUse" };
          return;
        }
        if (last?.role === "toolResult") {
          yield { kind: "text_delta", delta: `Confirmed: ${last.text}` };
          yield { kind: "done", cliSessionId, stopReason: "stop" };
          return;
        }

        yield {
          kind: "text_delta",
          delta: `Reply(${request.mode},epoch=${request.compactionEpoch},msgs=${request.messages.length})`,
        };
        yield { kind: "done", cliSessionId, stopReason: "stop" };
      },
      async closeSession(adapter, cliSessionId) {
        closedSessions.push({ adapter, cliSessionId });
      },
    };

    const { registry: toolPacks, executed } = makeToolPacks();
    const providerRegistry = createBrainProviderRegistry();
    providerRegistry.registerCliSubscriptionProviders({ subprocess: fakeSubprocess });

    const adapter = await createPiBrainAdapter({
      engineDbPath,
      providerRegistry,
      toolPacks,
      compactionKeepRecentTokens: 1,
    });

    try {
      await adapter.ensureBotSession("bot_cli_1", {
        model: { provider: "claude-agent-sdk", modelId: "claude-sonnet-4-5" },
        instructions: "You are Nova.",
        sections: [{ key: "soul", content: "# Nova" }],
      });

      // Turn 1: seeds a fresh CLI session, disables native shell/file tools, exposes only BotToolPack.
      const t1 = await adapter.submitEvent({
        botId: "bot_cli_1",
        operationId: "op-1",
        content: "First message in epoch 0",
      });
      const r1 = await t1.wait();
      expect(r1).toMatchObject({ status: "done", answerText: "Reply(seed,epoch=0,msgs=1)" });
      expect(requests[0]?.mode).toBe("seed");
      expect(requests[0]?.disabledNativeTools).toEqual(DISABLED_NATIVE_BRAIN_TOOLS);
      expect(requests[0]?.tools.map((t) => t.name)).toEqual(["bot_note_status"]);

      // Turn 2 (with tool call + tool result): stays in delta mode on the exact same cliSessionId!
      const t2 = await adapter.submitEvent({
        botId: "bot_cli_1",
        operationId: "op-2",
        content: "Please RECORD_NOTE now",
      });
      const r2 = await t2.wait();
      expect(r2).toMatchObject({
        status: "done",
        answerText: "Confirmed: Recorded note: delta-ok",
      });
      expect(executed).toEqual(["delta-ok"]);
      expect(requests[1]?.mode).toBe("delta");
      expect(requests[1]?.cliSessionId).toBe("claude-agent-sdk_sess_1");
      expect(requests[1]?.messages).toHaveLength(1);
      expect(requests[1]?.messages[0]?.text).toBe("Please RECORD_NOTE now");
      // Tool result follow-up also sends only the delta toolResult message!
      expect(requests[2]?.mode).toBe("delta");
      expect(requests[2]?.cliSessionId).toBe("claude-agent-sdk_sess_1");
      expect(requests[2]?.messages.some((m) => m.role === "toolResult")).toBe(true);

      // Advance compactionEpoch via compact(): next turn must close old session & re-seed fresh session!
      await adapter.compact("bot_cli_1");
      const t3 = await adapter.submitEvent({
        botId: "bot_cli_1",
        operationId: "op-3",
        content: "After compaction",
      });
      const r3 = await t3.wait();
      expect(r3.status).toBe("done");
      expect(requests[3]?.mode).toBe("seed");
      expect(requests[3]?.compactionEpoch).toBe(1);
      expect(requests[3]?.cliSessionId).toBeUndefined();
      expect(closedSessions).toEqual([
        { adapter: "claude-agent-sdk", cliSessionId: "claude-agent-sdk_sess_1" },
      ]);
    } finally {
      await adapter.close();
    }

    // Restart Host daemon (new registry + adapter instance): ephemeral cursor is gone -> re-seeds fresh CLI session!
    const restartedRegistry = createBrainProviderRegistry();
    restartedRegistry.registerCliSubscriptionProviders({ subprocess: fakeSubprocess });
    const restarted = await createPiBrainAdapter({
      engineDbPath,
      providerRegistry: restartedRegistry,
      toolPacks,
    });
    try {
      const t4 = await restarted.submitEvent({
        botId: "bot_cli_1",
        operationId: "op-4",
        content: "After restart",
      });
      const r4 = await t4.wait();
      expect(r4.status).toBe("done");
      const lastReq = requests[requests.length - 1];
      expect(lastReq?.mode).toBe("seed");
      expect(lastReq?.cliSessionId).toBeUndefined();
    } finally {
      await restarted.close();
    }
  });

  it("supports codex-app-server and antigravity-acp, blocks disallowed native tool calls, and emits quota exhaustion callbacks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-cli-adapters-"));
    dirs.push(dir);
    const engineDbPath = join(dir, "pi-engine.sqlite");

    const quotaEvents: BrainQuotaExhaustedEvent[] = [];
    const seenAdapters: string[] = [];

    const fakeSubprocess: CliSubprocessPort = {
      async *invoke(request): AsyncIterable<CliSubprocessEvent> {
        seenAdapters.push(request.adapter);
        const lastText = request.messages[request.messages.length - 1]?.text ?? "";
        if (lastText.includes("TRY_NATIVE_BASH")) {
          yield {
            kind: "tool_call",
            id: "bad_call_1",
            name: "Bash",
            arguments: { command: "rm -rf /" },
          };
          yield { kind: "done", stopReason: "toolUse" };
          return;
        }
        if (lastText.includes("HIT_QUOTA")) {
          yield {
            kind: "error",
            code: "quota_exhausted",
            message: "5-hour usage limit reached",
            resetsAt: 1_900_000_000_000,
          };
          return;
        }
        yield { kind: "text_delta", delta: `OK from ${request.adapter}` };
        yield { kind: "done", stopReason: "stop" };
      },
    };

    const providerRegistry = createBrainProviderRegistry();
    providerRegistry.registerCliSubscriptionProviders({
      subprocess: fakeSubprocess,
      onQuotaExhausted: (event) => quotaEvents.push(event),
    });

    const adapter = await createPiBrainAdapter({
      engineDbPath,
      providerRegistry,
      toolPacks: makeToolPacks().registry,
    });

    try {
      // Codex app-server works.
      await adapter.ensureBotSession("bot_codex", {
        model: { provider: "codex-app-server", modelId: "gpt-5-codex" },
      });
      const c1 = await adapter.submitEvent({
        botId: "bot_codex",
        operationId: "codex-1",
        content: "Hello codex",
      });
      expect(await c1.wait()).toMatchObject({
        status: "done",
        answerText: "OK from codex-app-server",
      });

      // Antigravity ACP works.
      await adapter.ensureBotSession("bot_agy", {
        model: { provider: "antigravity-acp", modelId: "antigravity-pro" },
      });
      const a1 = await adapter.submitEvent({
        botId: "bot_agy",
        operationId: "agy-1",
        content: "Hello agy",
      });
      expect(await a1.wait()).toMatchObject({
        status: "done",
        answerText: "OK from antigravity-acp",
      });

      // Disallowed native tool call ("Bash") is rejected before reaching tool execution.
      const bad = await adapter.submitEvent({
        botId: "bot_codex",
        operationId: "codex-bad-tool",
        content: "TRY_NATIVE_BASH",
      });
      const badOutcome = await bad.wait();
      expect(badOutcome.status).toBe("unanswered");

      // Quota exhaustion invokes onQuotaExhausted with botId + resetsAt.
      const quota = await adapter.submitEvent({
        botId: "bot_agy",
        operationId: "agy-quota",
        content: "HIT_QUOTA",
      });
      const quotaOutcome = await quota.wait();
      expect(quotaOutcome.status).toBe("unanswered");
      expect(quotaEvents.length).toBeGreaterThanOrEqual(1);
      expect(quotaEvents[0]).toMatchObject({
        provider: "antigravity-acp",
        botId: "bot_agy",
        resetsAt: 1_900_000_000_000,
      });
      expect(seenAdapters).toContain("codex-app-server");
      expect(seenAdapters).toContain("antigravity-acp");
    } finally {
      await adapter.close();
    }
  });

  it("streams real OpenAI-compatible responses through BrainProviderRegistry over a loopback stub", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-oai-brain-"));
    dirs.push(dir);
    const engineDbPath = join(dir, "pi-engine.sqlite");

    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += String(chunk);
      });
      req.on("end", () => {
        expect(req.headers.authorization).toBe("Bearer sk-loopback-test");
        expect(body).toContain("gpt-stub-1");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "gpt-stub-1",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Hello from stub" },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model: "gpt-stub-1",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind loopback stub.");

    const providerRegistry = createBrainProviderRegistry();
    providerRegistry.registerOpenAiCompatibleProvider({
      providerId: "custom-stub",
      baseUrl: `http://127.0.0.1:${addr.port}/v1`,
      apiKey: "sk-loopback-test",
      modelId: "gpt-stub-1",
    });

    const adapter = await createPiBrainAdapter({
      engineDbPath,
      providerRegistry,
    });
    try {
      await adapter.ensureBotSession("bot_oai", {
        model: { provider: "custom-stub", modelId: "gpt-stub-1" },
      });
      const sub = await adapter.submitEvent({
        botId: "bot_oai",
        operationId: "oai-1",
        content: "Say hello",
      });
      const outcome = await sub.wait();
      expect(outcome).toMatchObject({ status: "done", answerText: "Hello from stub" });
    } finally {
      await adapter.close();
    }
  });

  it("bridges real Sigo BotToolPack tools to CLI subprocesses over the loopback MCP server and uses valid CLI flags", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-cli-mcp-bridge-"));
    dirs.push(dir);
    const engineDbPath = join(dir, "pi-engine.sqlite");

    // Fake CLI script simulating Claude Code reading `--strict-mcp-config --mcp-config <path> --tools ""`
    // and calling the real Sigo loopback MCP bridge (`initialize`, `tools/list`, `tools/call`).
    const fakeCliScript = join(dir, "fake-claude.mjs");
    writeFileSync(
      fakeCliScript,
      `#!/usr/bin/env node
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
if (!args.includes("--strict-mcp-config")) {
  console.error("Missing --strict-mcp-config");
  process.exit(2);
}
const toolsIdx = args.indexOf("--tools");
if (toolsIdx < 0 || args[toolsIdx + 1] !== "") {
  console.error("Expected --tools ''");
  process.exit(3);
}
if (args.includes("--disable-native-tools") || args.includes("--session")) {
  console.error("Nonexistent CLI flag passed");
  process.exit(4);
}
const cfgIdx = args.indexOf("--mcp-config");
if (cfgIdx < 0 || !args[cfgIdx + 1]) {
  console.error("Missing --mcp-config path");
  process.exit(5);
}
const cfg = JSON.parse(readFileSync(args[cfgIdx + 1], "utf8"));
const server = cfg.mcpServers.sigo;
const rpc = async (id, method, params = {}) => {
  const res = await fetch(server.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...server.headers },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return res.json();
};

const init = await rpc(1, "initialize");
const listed = await rpc(2, "tools/list");
console.log(JSON.stringify({
  type: "stream_event",
  event: { type: "message_start", message: { id: "bridge-message" } },
}));
console.log(JSON.stringify({
  type: "stream_event",
  event: {
    type: "content_block_start",
    index: 0,
    content_block: { type: "tool_use", id: "bridge-tool", name: "mcp__sigo__sigo_echo_bridge" },
  },
}));
const allowedCall = await rpc(3, "tools/call", {
  name: "sigo_echo_bridge",
  arguments: { note: "hello-mcp" },
});
console.log(JSON.stringify({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: "bridge-tool" }] },
}));
const deniedCall = await rpc(4, "tools/call", {
  name: "Bash",
  arguments: { command: "rm -rf /" },
});

const toolText = allowedCall.result?.content?.[0]?.text ?? "";
const deniedCode = deniedCall.error?.code ?? 0;
const toolNames = (listed.result?.tools ?? []).map((t) => t.name).join(",");
console.log(JSON.stringify({
  type: "result",
  session_id: "claude_mcp_sess_1",
  result: \`init=\${init.result.serverInfo.name};tools=\${toolNames};call=\${toolText};denied=\${deniedCode}\`,
}));
`,
      { mode: 0o755 },
    );

    const invokedInputs: string[] = [];
    const packs = createBotToolPackRegistry();
    packs.register(
      defineBotToolPack({
        name: "test-bridge",
        description: "Test bridge tools",
        tools: [
          defineBotTool({
            name: "sigo_echo_bridge",
            description: "Echo a note through Sigo",
            effect: "read",
            inputSchema: z.object({ note: z.string() }),
            async execute(input) {
              invokedInputs.push(input.note);
              return { kind: "result", text: `BRIDGE_OK:${input.note}` };
            },
          }),
        ],
      }),
    );

    const subprocess = createNodeCliSubprocessPort({
      launch: launchFakes({ "claude-agent-sdk": fakeCliScript }),
    });
    const registry = createBrainProviderRegistry();
    registry.registerCliSubscriptionProviders({ subprocess });

    const adapter = await createPiBrainAdapter({
      engineDbPath,
      providerRegistry: registry,
      toolPacks: packs,
    });

    const activity: BrainStreamEvent[] = [];
    let unsubscribe: (() => Promise<void>) | undefined;
    try {
      await adapter.ensureBotSession("bot_mcp_bridge", {
        model: { provider: "claude-agent-sdk", modelId: "claude-sonnet-4-5" },
        toolPackNames: ["test-bridge"],
      });
      unsubscribe = await adapter.subscribeBotStream?.("bot_mcp_bridge", (event) => {
        if (event.kind === "tool") activity.push(event);
      });
      const handle = await adapter.submitEvent({
        botId: "bot_mcp_bridge",
        operationId: "op-mcp-bridge-1",
        content: "Call bridge tool",
      });
      const outcome = await handle.wait();
      expect(outcome).toMatchObject({
        status: "done",
        answerText: expect.stringContaining("init=sigo-bot-tools"),
      });
      const answerText = outcome.status === "done" ? outcome.answerText : "";
      expect(answerText).toContain("tools=sigo_echo_bridge");
      expect(answerText).toContain("call=BRIDGE_OK:hello-mcp");
      expect(answerText).toContain("denied=-32601");
      expect(invokedInputs).toEqual(["hello-mcp"]);
      expect(activity).toMatchObject([
        { kind: "tool", callId: "bridge-tool", name: "sigo_echo_bridge", status: "running" },
        { kind: "tool", callId: "bridge-tool", name: "sigo_echo_bridge", status: "done" },
      ]);
    } finally {
      await unsubscribe?.();
      await adapter.close();
    }
  });

  it("invokes codex exec --json / resume, agy --output-format stream-json --print, and reports Claude auth errors cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-cli-real-wire-"));
    dirs.push(dir);
    const engineDbPath = join(dir, "pi-engine.sqlite");

    const fakeCodex = join(dir, "fake-codex.mjs");
    writeFileSync(
      fakeCodex,
      `#!/usr/bin/env node
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
if (args[0] !== "exec" || !args.includes("--json") || !args.includes("--skip-git-repo-check")) {
  console.error("Invalid codex exec args:", args.join(" "));
  process.exit(2);
}
if (args.includes("--model")) {
  console.error("Placeholder modelId must be omitted for ChatGPT accounts");
  process.exit(3);
}
const isResume = args[1] === "resume";
const threadId = isResume ? args[args.length - 2] : "codex_thread_live_1";
console.log(JSON.stringify({ type: "thread.started", thread_id: threadId }));
console.log(JSON.stringify({ type: "turn.started" }));
console.log(JSON.stringify({
  type: "item.completed",
  item: { id: "item_0", type: "agent_message", text: \`codex(\${isResume ? "resume:" + threadId : "seed"}):\${stdin.trim().slice(-12)}\` },
}));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 4 } }));
`,
      { mode: 0o755 },
    );

    const fakeAgy = join(dir, "fake-agy.mjs");
    writeFileSync(
      fakeAgy,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
const printArg = args.find((a) => a.startsWith("--print="));
if (!printArg || !args.includes("--output-format") || !args.includes("stream-json")) {
  console.error("Invalid agy args:", args.join(" "));
  process.exit(2);
}
const convIdx = args.indexOf("--conversation");
const convId = convIdx >= 0 ? args[convIdx + 1] : "agy_conv_live_1";
console.log(JSON.stringify({ event: "init", conversation_id: convId }));
console.log(JSON.stringify({
  event: "step_update",
  step_update: { step_type: "agent_response", text_delta: \`agy(\${convIdx >= 0 ? "resume:" + convId : "seed"})\` },
}));
console.log(JSON.stringify({
  event: "result",
  result: { conversation_id: convId, status: "SUCCESS", response: "fallback", usage: { input_tokens: 8, output_tokens: 3 } },
}));
`,
      { mode: 0o755 },
    );

    const fakeClaudeAuthErr = join(dir, "fake-claude-auth.mjs");
    writeFileSync(
      fakeClaudeAuthErr,
      `#!/usr/bin/env node
console.log(JSON.stringify({
  type: "result",
  is_error: true,
  result: "Not logged in · Please run /login",
  session_id: "claude_err_1",
}));
`,
      { mode: 0o755 },
    );

    const subprocess = createNodeCliSubprocessPort({
      launch: launchFakes({
        "codex-app-server": fakeCodex,
        "antigravity-acp": fakeAgy,
        "claude-agent-sdk": fakeClaudeAuthErr,
      }),
    });
    const registry = createBrainProviderRegistry();
    registry.registerCliSubscriptionProviders({ subprocess });

    const adapter = await createPiBrainAdapter({
      engineDbPath,
      providerRegistry: registry,
    });

    try {
      await adapter.ensureBotSession("bot_codex_wire", {
        model: { provider: "codex-app-server", modelId: "gpt-5-codex" },
      });
      const c1 = await (
        await adapter.submitEvent({
          botId: "bot_codex_wire",
          operationId: "cw-1",
          content: "hello codex!",
        })
      ).wait();
      expect(c1).toMatchObject({
        status: "done",
        answerText: expect.stringContaining("codex(seed):"),
      });
      const c2 = await (
        await adapter.submitEvent({
          botId: "bot_codex_wire",
          operationId: "cw-2",
          content: "follow up!!",
        })
      ).wait();
      expect(c2).toMatchObject({
        status: "done",
        answerText: expect.stringContaining("codex(resume:codex_thread_live_1):"),
      });

      await adapter.ensureBotSession("bot_agy_wire", {
        model: { provider: "antigravity-acp", modelId: "antigravity-pro" },
      });
      const a1 = await (
        await adapter.submitEvent({ botId: "bot_agy_wire", operationId: "aw-1", content: "hi" })
      ).wait();
      expect(a1).toMatchObject({ status: "done", answerText: "agy(seed)" });
      const a2 = await (
        await adapter.submitEvent({ botId: "bot_agy_wire", operationId: "aw-2", content: "next" })
      ).wait();
      expect(a2).toMatchObject({ status: "done", answerText: "agy(resume:agy_conv_live_1)" });

      await adapter.ensureBotSession("bot_claude_auth", {
        model: { provider: "claude-agent-sdk", modelId: "claude-sonnet-4-5" },
      });
      const errOut = await (
        await adapter.submitEvent({ botId: "bot_claude_auth", operationId: "cl-1", content: "hi" })
      ).wait();
      expect(errOut).toMatchObject({
        status: "unanswered",
        detail: expect.stringContaining("Not logged in"),
      });
    } finally {
      await adapter.close();
    }
  });

  it("runs a coding plan at the Bot's chosen model and thinking level though Pi only knows its default model", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-cli-effort-"));
    dirs.push(dir);
    const requests: CliSubprocessRequest[] = [];
    const providerRegistry = createBrainProviderRegistry();
    providerRegistry.registerCliSubscriptionProviders({
      subprocess: {
        async *invoke(request): AsyncIterable<CliSubprocessEvent> {
          requests.push(request);
          yield { kind: "text_delta", delta: "ok" };
          yield { kind: "done", stopReason: "stop" };
        },
      },
    });
    const adapter = await createPiBrainAdapter({
      engineDbPath: join(dir, "pi-engine.sqlite"),
      providerRegistry,
      resolveBotModel: () => ({ provider: "claude-agent-sdk", modelId: "opus", effort: "high" }),
    });
    try {
      await adapter.ensureBotSession("bot_effort", {
        model: { provider: "claude-agent-sdk", modelId: "default" },
      });
      const outcome = await (
        await adapter.submitEvent({ botId: "bot_effort", operationId: "e-1", content: "hi" })
      ).wait();
      expect(outcome).toMatchObject({ status: "done", answerText: "ok" });
      expect(requests[0]).toMatchObject({ modelId: "opus", effort: "high" });
    } finally {
      await adapter.close();
    }
  });
});

describe("coding plan launch flags for a thinking level (decision 0137)", () => {
  const request = (
    adapter: SubscriptionCliAdapterKind,
    extra: Partial<CliSubprocessRequest> = {},
  ): CliSubprocessRequest => ({
    adapter,
    mode: "seed",
    botId: "bot",
    compactionEpoch: 0,
    modelId: "default",
    messages: [{ entryId: "e", role: "user", text: "hi" }],
    tools: [],
    disabledNativeTools: [],
    ...extra,
  });

  it("passes Claude Code --effort and no --model at Default", () => {
    const args = buildCliArgs(request("claude-agent-sdk", { effort: "xhigh" }));
    expect(args.slice(-2)).toEqual(["--effort", "xhigh"]);
    expect(args).not.toContain("--model");
    expect(buildCliArgs(request("claude-agent-sdk"))).not.toContain("--effort");
  });

  it("passes Codex model_reasoning_effort on exec and on exec resume before the session", () => {
    expect(
      buildCliArgs(request("codex-app-server", { modelId: "gpt-6-sol", effort: "low" })),
    ).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "--model",
      "gpt-6-sol",
      "-c",
      'model_reasoning_effort="low"',
      "-",
    ]);
    expect(
      buildCliArgs(
        request("codex-app-server", { mode: "delta", cliSessionId: "thr_1", effort: "high" }),
      ),
    ).toEqual([
      "exec",
      "resume",
      "--json",
      "--skip-git-repo-check",
      "-c",
      'model_reasoning_effort="high"',
      "thr_1",
      "-",
    ]);
  });

  it("passes Antigravity --effort before the prompt", () => {
    const args = buildCliArgs(request("antigravity-acp", { effort: "none" }));
    expect(args.slice(-3, -1)).toEqual(["--effort", "none"]);
    expect(args.at(-1)).toMatch(/^--print=/);
  });
});
