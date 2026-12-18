import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import type {
  CodingPlanReadiness,
  ConnectCustomEndpointResponse,
  ConnectModelCredentialResponse,
  CredentialBalanceResult,
  DisconnectModelCredentialResponse,
  DiscoverCustomModelsResponse,
  ModelCredentialSummary,
  ModelReadiness,
  RecheckModelCredentialResponse,
  ReplaceModelCredentialResponse,
} from "@sigo/model-access/contract";
import { act } from "react";
import type { createRoot } from "test-renderer";
import { vi } from "vitest";

import type { SheetController } from "../../../ui/index.ts";

export type MockResult<T> =
  | { readonly ok: true; readonly response: T }
  | { readonly ok: false; readonly error: unknown };

function plan(
  codingPlan: CodingPlanReadiness["codingPlan"],
  displayName: string,
  readiness: Omit<ModelReadiness, "checkedAt">,
): CodingPlanReadiness {
  return { codingPlan, displayName, readiness: { ...readiness, checkedAt: 1 } };
}

export const CODING_PLANS: readonly CodingPlanReadiness[] = [
  plan("claude-code", "Claude Code", {
    state: "sign_in_required",
    codingPlan: "claude-code",
    fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
  }),
  plan("codex", "Codex", { state: "ready", codingPlan: "codex", fix: null }),
  plan("antigravity", "Antigravity", {
    state: "not_found",
    codingPlan: "antigravity",
    fix: {
      kind: "install",
      codingPlan: "antigravity",
      guideUrl: "https://antigravity.google/download",
    },
  }),
];

export function createDefaultCredential(): ModelCredentialSummary {
  return {
    id: "cred_anth_1",
    environmentId: "env_local",
    provider: "anthropic",
    mode: "byok_api",
    keyLast4: "4f2a",
    status: "ok",
    checkedAt: 1,
    protocol: "anthropic-messages",
    createdAt: 1,
    updatedAt: 1,
  };
}

export interface AddProviderTransportHarness {
  readonly postRequests: Array<{ method: string; body: Record<string, unknown> }>;
  nextConnectResult: MockResult<ConnectModelCredentialResponse>;
  nextReplaceResult: MockResult<ReplaceModelCredentialResponse>;
  nextRecheckResult: MockResult<RecheckModelCredentialResponse>;
  nextDisconnectResult: MockResult<DisconnectModelCredentialResponse>;
  nextBalanceResult: CredentialBalanceResult;
  nextCustomDiscoverResult: MockResult<DiscoverCustomModelsResponse>;
  nextCustomConnectResult: MockResult<ConnectCustomEndpointResponse>;
  reset(): void;
  readonly rpc: DaemonRpcClient;
}

export function createAddProviderTransportHarness(): AddProviderTransportHarness {
  const postRequests: Array<{ method: string; body: Record<string, unknown> }> = [];
  const harness: AddProviderTransportHarness = {
    postRequests,
    nextConnectResult: { ok: false, error: new Error("uninitialized") },
    nextReplaceResult: { ok: false, error: new Error("uninitialized") },
    nextRecheckResult: { ok: false, error: new Error("uninitialized") },
    nextDisconnectResult: { ok: false, error: new Error("uninitialized") },
    nextBalanceResult: {
      credentialId: "cred_anth_1",
      provider: "openrouter",
      status: "available",
      currency: "USD",
      amount: 12.4,
      formatted: "$12.40 left",
    },
    nextCustomDiscoverResult: { ok: false, error: new Error("uninitialized") },
    nextCustomConnectResult: { ok: false, error: new Error("uninitialized") },
    reset() {
      postRequests.length = 0;
      const defaultCredential = createDefaultCredential();
      harness.nextConnectResult = {
        ok: true,
        response: {
          credential: defaultCredential,
          slots: {
            botId: "bot_iris",
            brain: {
              mode: "byok_api",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              credentialId: "cred_anth_1",
            },
            routineCheap: {
              mode: "byok_api",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              credentialId: "cred_anth_1",
            },
            updatedAt: 1,
          },
          readiness: { state: "ready", credentialId: "cred_anth_1", fix: null, checkedAt: 1 },
        },
      };
      harness.nextReplaceResult = {
        ok: true,
        response: {
          credential: {
            ...defaultCredential,
            keyLast4: "99aa",
            updatedAt: 2,
            checkedAt: 2,
          },
        },
      };
      harness.nextRecheckResult = {
        ok: true,
        response: {
          ok: true,
          credential: { ...defaultCredential, checkedAt: 2 },
        },
      };
      harness.nextDisconnectResult = {
        ok: true,
        response: {
          deleted: true,
          credentialId: "cred_anth_1",
          updatedBotIds: ["bot_iris", "bot_atlas"],
        },
      };
      harness.nextBalanceResult = {
        credentialId: "cred_anth_1",
        provider: "openrouter",
        status: "available",
        currency: "USD",
        amount: 12.4,
        formatted: "$12.40 left",
      };
      harness.nextCustomDiscoverResult = {
        ok: true,
        response: {
          normalizedBaseUrl: "https://llm.internal.example.com/v1",
          models: ["qwen2.5-coder:32b", "llama3.3:70b", "deepseek-r1:32b"],
        },
      };
      harness.nextCustomConnectResult = {
        ok: true,
        response: {
          credential: {
            id: "cred_custom_1",
            environmentId: "env_local",
            provider: "custom",
            mode: "custom_https",
            baseUrl: "https://llm.internal.example.com/v1",
            keyLast4: "",
            status: "ok",
            checkedAt: 2,
            protocol: "openai-completions",
            createdAt: 2,
            updatedAt: 2,
          },
          readiness: { state: "ready", credentialId: "cred_custom_1", fix: null, checkedAt: 2 },
        },
      };
    },
    rpc: createFakeRpcClient(({ method, input: body }) => {
      postRequests.push({ method, body });
      if (method === "ConnectCredential") {
        if (!harness.nextConnectResult.ok) throw harness.nextConnectResult.error;
        return harness.nextConnectResult.response;
      }
      if (method === "ReplaceCredential") {
        if (!harness.nextReplaceResult.ok) throw harness.nextReplaceResult.error;
        return harness.nextReplaceResult.response;
      }
      if (method === "RecheckCredential") {
        if (!harness.nextRecheckResult.ok) throw harness.nextRecheckResult.error;
        return harness.nextRecheckResult.response;
      }
      if (method === "DisconnectCredential") {
        if (!harness.nextDisconnectResult.ok) throw harness.nextDisconnectResult.error;
        return harness.nextDisconnectResult.response;
      }
      if (method === "GetCredentialBalance") {
        return harness.nextBalanceResult;
      }
      if (method === "DiscoverCustomModels") {
        if (!harness.nextCustomDiscoverResult.ok) throw harness.nextCustomDiscoverResult.error;
        return harness.nextCustomDiscoverResult.response;
      }
      if (method === "ConnectCustomEndpoint") {
        if (!harness.nextCustomConnectResult.ok) throw harness.nextCustomConnectResult.error;
        return harness.nextCustomConnectResult.response;
      }
      if (method === "UpdateSlots") {
        return {
          slots: {
            botId: String(body["botId"] ?? "bot_iris"),
            brain: body["brain"],
            routineCheap: body["brain"],
            updatedAt: 2,
          },
          readiness: { state: "ready", fix: null, checkedAt: 2 },
        };
      }
      if (method === "StartCodingPlanSignIn") {
        return {
          terminal: { coreId: "core_1", terminalId: "t-sign-in" },
          command: "claude auth login",
        };
      }
      return {};
    }),
  };
  harness.reset();
  return harness;
}

export function collectText(node: { props?: { children?: unknown }; children?: unknown }): string {
  const kids = node.props?.children;
  if (typeof kids === "string" || typeof kids === "number") return String(kids);
  if (Array.isArray(kids)) {
    return kids
      .map((child) => {
        if (typeof child === "string" || typeof child === "number") return String(child);
        if (child && typeof child === "object") {
          return collectText(child as { props?: { children?: unknown } });
        }
        return "";
      })
      .join("");
  }
  if (kids && typeof kids === "object") {
    return collectText(kids);
  }
  return "";
}

export function allTexts(root: ReturnType<typeof createRoot>): string[] {
  return root.container.queryAll((node) => node.type === "Text").map((node) => collectText(node));
}

export async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

export function mockController() {
  return {
    present: vi.fn<SheetController<void>["present"]>().mockResolvedValue({ status: "cancelled" }),
    confirm: vi.fn<SheetController<void>["confirm"]>(),
    cancel: vi.fn<SheetController<void>["cancel"]>(),
  } satisfies SheetController<void>;
}
