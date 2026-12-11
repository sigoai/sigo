import { randomUUID } from "node:crypto";

import type { BotApiTransport } from "@sigo/bots/client";
import { BOT_API_PATHS, createBotResponseSchema } from "@sigo/bots/contract";
import type { DefaultBotResponderRequest } from "@sigo/bots/server";
import { updateModelSlots } from "@sigo/model-access/client";
import type {
  CliSubscriptionKind,
  HostRuntimeStatus,
  UpdateModelSlotsRequest,
} from "@sigo/model-access/contract";
import type { LoginShellPort } from "@sigo/model-access/server";
import type {
  CliSubprocessEvent,
  CliSubprocessPort,
  CliSubprocessRequest,
} from "@sigo/pi-brain-adapter";

/** One scripted model reply: plain text, or a Sigo tool call (optionally preceded by text). */
export type FakeCodingPlanStaticStep =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool_call";
      readonly id?: string;
      readonly name: string;
      readonly args: Record<string, unknown>;
      readonly text?: string;
    };

export type FakeCodingPlanStep =
  | FakeCodingPlanStaticStep
  | {
      readonly kind: "fn";
      readonly respond: (
        request: CliSubprocessRequest,
      ) => FakeCodingPlanStaticStep | Promise<FakeCodingPlanStaticStep>;
    };

const BINARIES: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "claude",
  codex: "codex",
  antigravity: "agy",
};

const ADAPTERS = {
  "claude-code": "claude-agent-sdk",
  codex: "codex-app-server",
  antigravity: "antigravity-acp",
} as const;

const MODEL_IDS: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "claude-sonnet-4-5",
  codex: "gpt-5-codex",
  antigravity: "antigravity-pro",
};

function toResponderRequest(request: CliSubprocessRequest): DefaultBotResponderRequest {
  return {
    systemPrompt: request.systemPrompt ?? "",
    messages: request.messages.map((message) => ({
      role: message.role,
      text: message.text,
      ...(message.toolName !== undefined && { toolName: message.toolName }),
      ...(message.toolCallId !== undefined && { toolCallId: message.toolCallId }),
    })),
    toolNames: request.tools.map((tool) => tool.name),
  };
}

/**
 * Fake login shell answering the host runtime discovery probe: each listed coding agent is found at
 * `/opt/fake/bin/<command>` with the given login status; unlisted agents are not found.
 */
export function fakeLoginShell(
  agents: Partial<
    Record<CliSubscriptionKind, { readonly status?: HostRuntimeStatus; readonly version?: string }>
  >,
): LoginShellPort {
  return {
    async run() {
      return (Object.keys(BINARIES) as CliSubscriptionKind[])
        .map((kind) => {
          const agent = agents[kind];
          const status = agent ? (agent.status ?? "ready") : "not_found";
          const path = status === "not_found" ? "" : `/opt/fake/bin/${BINARIES[kind]}`;
          const version = agent?.version ?? `${BINARIES[kind]} 1.0.0`;
          return `sigo-host-runtime:${kind}\t${path}\t${status}\t${version}\n`;
        })
        .join("");
    },
  };
}

export interface FakeCodingPlan {
  /** Fake login shell whose discovery reports only `installed` coding agents, all signed in. */
  readonly loginShell: LoginShellPort;
  /** Fake coding plan subprocess port injected at the same port production uses. */
  readonly cliSubprocess: CliSubprocessPort;
  /** Every request the Bot brain sent to the coding plan, in order. */
  readonly recordedRequests: readonly CliSubprocessRequest[];
  queueResponses(steps: readonly FakeCodingPlanStep[]): void;
}

/**
 * Scripted coding plan for Companion integration tests. The fake never reports a CLI session,
 * so every brain call is a full seed request carrying the system prompt and whole transcript.
 */
export function createFakeCodingPlan(
  options: {
    readonly installed?: readonly CliSubscriptionKind[];
    /** Reply used once scripted steps run out; otherwise the fake ends the turn without text. */
    readonly defaultResponder?: (request: DefaultBotResponderRequest) => FakeCodingPlanStaticStep;
  } = {},
): FakeCodingPlan {
  const installed = new Set(options.installed ?? ["codex"]);
  const recordedRequests: CliSubprocessRequest[] = [];
  const queue: FakeCodingPlanStep[] = [];

  return {
    loginShell: fakeLoginShell(Object.fromEntries([...installed].map((kind) => [kind, {}]))),
    cliSubprocess: {
      async *invoke(request): AsyncIterable<CliSubprocessEvent> {
        recordedRequests.push(request);
        const next = queue.shift();
        const step =
          next?.kind === "fn"
            ? await next.respond(request)
            : (next ?? options.defaultResponder?.(toResponderRequest(request)));
        if (!step) {
          yield { kind: "done", stopReason: "stop" };
          return;
        }
        if (step.text) yield { kind: "text_delta", delta: step.text };
        if (step.kind === "tool_call") {
          yield {
            kind: "tool_call",
            id: step.id ?? `call_${randomUUID().slice(0, 8)}`,
            name: step.name,
            arguments: step.args,
          };
          yield { kind: "done", stopReason: "toolUse" };
          return;
        }
        yield { kind: "done", stopReason: "stop" };
      },
    },
    get recordedRequests() {
      return recordedRequests;
    },
    queueResponses(steps) {
      queue.push(...steps);
    },
  };
}

/** Bot model update selecting a coding plan for both the Bot and its Routines. */
export function codingPlanSelection(
  cliKind: CliSubscriptionKind,
  botId: string,
): UpdateModelSlotsRequest {
  const target = {
    mode: "subscription_cli",
    provider: ADAPTERS[cliKind],
    modelId: MODEL_IDS[cliKind],
    cliKind,
  } as const;
  return { botId, brain: target, routineCheap: target };
}

/**
 * Bot API transport that selects a coding plan as the Bot model of every Bot it creates, so each
 * Bot in the test answers through the fake coding plan. Transitional: removed by SIGO-638, whose
 * new Bots pick the first ready coding plan on their own.
 */
export function withCodingPlanForNewBots<T extends BotApiTransport>(
  transport: T,
  session: { readonly origin: string; readonly cookie: string },
  cliKind: CliSubscriptionKind = "codex",
): T {
  return {
    ...transport,
    async postJson(path, body, signal) {
      const result = await transport.postJson(path, body, signal);
      if (path !== BOT_API_PATHS.create) return result;
      const created = createBotResponseSchema.parse(result);
      await selectBotCodingPlan(session, created.bot.id, cliKind);
      return result;
    },
  };
}

/** Persist a coding plan as one Bot's model through the Companion model API. */
export async function selectBotCodingPlan(
  session: { readonly origin: string; readonly cookie: string },
  botId: string,
  cliKind: CliSubscriptionKind = "codex",
): Promise<void> {
  await updateModelSlots(
    {
      async postJson(path, body) {
        const response = await fetch(`${session.origin}${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: session.origin,
            Cookie: session.cookie,
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status} on ${path}`);
        return response.json();
      },
    },
    codingPlanSelection(cliKind, botId),
  );
}
