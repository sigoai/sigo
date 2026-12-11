import { randomUUID } from "node:crypto";

import type { DefaultBotResponderRequest } from "@sigo/bots/server";
import { updateModelSlots } from "@sigo/model-access/client";
import type { CliSubscriptionKind, UpdateModelSlotsRequest } from "@sigo/model-access/contract";
import type { CliProbePort } from "@sigo/model-access/server";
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

export interface FakeCodingPlan {
  /** Fake discovery probe reporting only `installed` coding agents as present. */
  readonly cliProbe: CliProbePort;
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
    cliProbe: {
      async which(binary) {
        const kind = (Object.keys(BINARIES) as CliSubscriptionKind[]).find(
          (key) => BINARIES[key] === binary,
        );
        return kind && installed.has(kind) ? `/opt/fake/bin/${binary}` : undefined;
      },
      async version(binary) {
        return `${binary} 1.0.0`;
      },
    },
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

/** Model slot update selecting a coding plan for both the brain and routine slots. */
export function codingPlanSelection(
  cliKind: CliSubscriptionKind,
  scopeId: string,
): UpdateModelSlotsRequest {
  const target = {
    mode: "subscription_cli",
    provider: ADAPTERS[cliKind],
    modelId: MODEL_IDS[cliKind],
    cliKind,
  } as const;
  return { scopeId, brain: target, routineCheap: target };
}

/**
 * Persist a coding plan as the environment Bot model selection through the Companion model API,
 * so every Bot in the test answers through the fake coding plan.
 */
export async function selectEnvironmentCodingPlan(
  session: { readonly origin: string; readonly cookie: string },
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
    codingPlanSelection(cliKind, "environment"),
  );
}
