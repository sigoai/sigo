import { ModelAccessRequestError } from "@sigo/model-access/client";
import type {
  CredentialBalanceResult,
  ModelAccessOverviewResponse,
  ModelCredentialSummary,
} from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Computer } from "../account/use-computers.ts";

const openUrl = vi.fn<(url: string) => Promise<void>>();
const postRequests: Array<{ envId: string; path: string; body: Record<string, unknown> }> = [];
const overviewsByEnv = new Map<string, ModelAccessOverviewResponse>();
const balancesByCredId = new Map<string, CredentialBalanceResult>();
const sheetPresent = vi.fn();
let nextReplaceFail = false;

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    h(name, props, props.children as never);
  return {
    View: host("View"),
    Text: host("Text"),
    TextInput: host("TextInput"),
    Pressable: host("Pressable"),
    ScrollView: host("ScrollView"),
    ActivityIndicator: host("ActivityIndicator"),
    Alert: { alert: vi.fn() },
    Linking: { openURL: openUrl },
    StyleSheet: {
      hairlineWidth: 0.5,
      create: <T extends Record<string, unknown>>(styles: T) => styles,
    },
  };
});

vi.mock("react-native-svg", async () => {
  const { createElement: h } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    h(name, props, props.children as never);
  return {
    default: host("Svg"),
    Svg: host("Svg"),
    Path: host("Path"),
  };
});

vi.mock("expo-clipboard", () => ({
  getStringAsync: vi.fn().mockResolvedValue(""),
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fg: "#ffffff",
    fgMuted: "#a0a0a0",
    fgSubtle: "#707070",
    fgDisabled: "#505050",
    fgOnAccent: "#000000",
    fgOnDanger: "#ffffff",
    accent: "#7c8cff",
    danger: "#ff4d4f",
    statusAttention: "#f59e0b",
    statusDone: "#22c55e",
    statusDoneDim: "#113322",
    surfaceCard: "#18181b",
    surfaceGrouped: "#09090b",
    surfaceGlass: "#1e1e22",
    fillKey: "#27272a",
    fillFaint: "#1f1f23",
    fillStrong: "#3f3f46",
    fillSegment: "#18181b",
    fillSegmentOn: "#3f3f46",
    lineHair: "#27272a",
    lineGlass: "#3f3f46",
    lineControl: "#52525b",
  }),
}));

vi.mock("../ui/index.ts", async () => {
  const { createElement: h, useState } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    h(name, props, props.children as never);
  return {
    Button: host("Button"),
    Callout: host("Callout"),
    FormScrollView: host("FormScrollView"),
    Icon: host("Icon"),
    Spinner: host("Spinner"),
    Sheet: ({ children, testID }: { children?: ReactNode; testID?: string }) =>
      h("Sheet", { testID }, children),
    SheetScrollView: host("SheetScrollView"),
    useSheetWith: <S,>() => {
      const [subject, setSubject] = useState<S | null>(null);
      return {
        subject,
        controller: {
          present: vi.fn().mockResolvedValue({ status: "cancelled" }),
          confirm: vi.fn(),
          cancel: vi.fn(),
        },
        present: async (next: S) => {
          sheetPresent(next);
          setSubject(next);
          return { status: "cancelled" as const };
        },
      };
    },
  };
});

vi.mock("../bots/use-account-bots.ts", () => ({
  useAccountBots: () => ({
    entries: [
      { environmentId: "env_local", bot: { id: "bot_juno", name: "Juno" } },
      { environmentId: "env_local", bot: { id: "bot_iris", name: "Iris" } },
      { environmentId: "env_local", bot: { id: "bot_atlas", name: "Atlas" } },
      { environmentId: "env_local", bot: { id: "bot_nova", name: "Nova" } },
      { environmentId: "env_cloud", bot: { id: "bot_scout", name: "Scout" } },
    ],
    inboxTasks: [],
    cloudUsage: undefined,
    loading: false,
    refresh: vi.fn(),
  }),
}));

vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: (_service: URL, envId: string) => ({ id: envId }),
}));

vi.mock("../environment-api.ts", () => ({
  createMobileBotTransport: (connection: { id: string }) => ({
    async postJson(path: string, body: Record<string, unknown>) {
      postRequests.push({ envId: connection.id, path, body });
      if (path === "/api/models/overview") {
        return (
          overviewsByEnv.get(connection.id) ?? {
            environmentId: connection.id,
            credentials: [],
            detectedClis: [],
            codingPlans: [],
            botModels: [],
            readiness: { state: "no_model", fix: null, checkedAt: null },
            quotaWindows: [],
          }
        );
      }
      if (path === "/api/models/credentials/balance") {
        const credId = String(body["credentialId"] ?? "");
        return (
          balancesByCredId.get(credId) ?? {
            credentialId: credId,
            provider: "anthropic",
            status: "unsupported",
          }
        );
      }
      if (path === "/api/models/credentials/replace") {
        if (nextReplaceFail) {
          throw new ModelAccessRequestError("invalid_key", "Rejected", 422);
        }
        return {
          credential: {
            id: String(body["credentialId"]),
            environmentId: connection.id,
            label: "Anthropic",
            provider: "anthropic",
            mode: "byok_api",
            modelId: "claude-sonnet-4-6",
            keyHint: "sk-a...88bb",
            keyLast4: "88bb",
            status: "ok",
            checkedAt: 2000,
            verifiedAt: 2000,
            createdAt: 1000,
            updatedAt: 2000,
          },
        };
      }
      if (path === "/api/models/credentials/disconnect") {
        return {
          deleted: true,
          credentialId: String(body["credentialId"]),
          updatedBotIds: ["bot_iris", "bot_atlas"],
        };
      }
      if (path === "/api/models/sign-in") {
        return {
          terminal: { coreId: "core_1", address: "t-sign-in" },
          command: "claude auth login",
        };
      }
      return {};
    },
  }),
}));

const { ModelsScreen, summarizeModelsOverview } = await import("./models-screen.tsx");

function collectText(node: { props?: { children?: unknown } }): string {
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
  if (kids && typeof kids === "object") return collectText(kids);
  return "";
}

function allTexts(root: ReturnType<typeof createRoot>): string[] {
  return root.container.queryAll((node) => node.type === "Text").map(collectText);
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function baseOverview(
  overrides: Partial<ModelAccessOverviewResponse> = {},
): ModelAccessOverviewResponse {
  return {
    environmentId: "env_local",
    credentials: [],
    detectedClis: [],
    codingPlans: [],
    botModels: [],
    readiness: { state: "no_model", fix: null, checkedAt: null },
    quotaWindows: [],
    ...overrides,
  };
}

function makeComputer(id: string, name: string, online: boolean): Computer {
  return {
    id,
    name,
    publicKey: `pk-${id}`,
    linkedAt: new Date(500),
    online,
    latencyMs: online ? 12 : null,
    lastSeenAt: new Date(1000),
  };
}

const ANTHROPIC_OK: ModelCredentialSummary = {
  id: "cred_anth",
  environmentId: "env_local",
  label: "Anthropic",
  provider: "anthropic",
  mode: "byok_api",
  modelId: "claude-sonnet-4-6",
  keyHint: "sk-a...4f2a",
  keyLast4: "4f2a",
  status: "ok",
  checkedAt: 1000,
  verifiedAt: 1000,
  createdAt: 1000,
  updatedAt: 1000,
};

const OPENROUTER_OK: ModelCredentialSummary = {
  id: "cred_or",
  environmentId: "env_local",
  label: "OpenRouter",
  provider: "openrouter",
  mode: "byok_api",
  modelId: "anthropic/claude-sonnet-4-6",
  keyHint: "sk-o...91d0",
  keyLast4: "91d0",
  status: "ok",
  checkedAt: 1000,
  verifiedAt: 1000,
  createdAt: 1000,
  updatedAt: 1000,
};

const DEEPSEEK_OK: ModelCredentialSummary = {
  id: "cred_ds",
  environmentId: "env_cloud",
  label: "DeepSeek",
  provider: "deepseek",
  mode: "byok_api",
  modelId: "deepseek-chat",
  keyHint: "sk-d...1234",
  keyLast4: "1234",
  status: "ok",
  checkedAt: 1000,
  verifiedAt: 1000,
  createdAt: 1000,
  updatedAt: 1000,
};

beforeEach(() => {
  openUrl.mockReset();
  postRequests.length = 0;
  overviewsByEnv.clear();
  balancesByCredId.clear();
  sheetPresent.mockReset();
  nextReplaceFail = false;
});

describe("ModelsScreen (IOSModels, SIGO-809)", () => {
  it("summarizes models without legacy Sigo free model copy", () => {
    expect(summarizeModelsOverview(undefined)).toBe("Not set up");
    expect(summarizeModelsOverview(baseOverview())).toBe("Not set up");
    expect(
      summarizeModelsOverview(
        baseOverview({
          codingPlans: [
            {
              codingPlan: "codex",
              displayName: "Codex",
              readiness: { state: "ready", fix: null, checkedAt: 1000 },
            },
          ],
        }),
      ),
    ).toBe("Codex");
    expect(
      summarizeModelsOverview(
        baseOverview({
          credentials: [ANTHROPIC_OK],
        }),
      ),
    ).toBe("Anthropic");
    expect(
      summarizeModelsOverview(
        baseOverview({
          credentials: [ANTHROPIC_OK, OPENROUTER_OK],
        }),
      ),
    ).toBe("2 connected");
    expect(
      summarizeModelsOverview(
        baseOverview({
          credentials: [{ ...ANTHROPIC_OK, status: "invalid_key", verifiedAt: null }],
        }),
      ),
    ).toBe("Needs attention");
  });

  it("renders empty state with 4 quick picks when nothing is connected and removes legacy AddCredentialForm", async () => {
    const computers = [makeComputer("env_local", "leendeMacBook-Pro", true)];
    overviewsByEnv.set("env_local", baseOverview());

    const client = createTestQueryClient();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(ModelsScreen, {
            service: new URL("https://sigo.test"),
            computers,
          }),
        ),
      );
    });
    await flush();

    const texts = allTexts(root);
    expect(texts).toContain("Connect a model so your Bots can answer");
    expect(texts).toContain("Claude Code");
    expect(texts).toContain("Codex");
    expect(texts).toContain("Anthropic key");
    expect(texts).toContain("OpenRouter key");
    expect(texts).toContain("Add provider");
    expect(texts.some((t) => t.includes("Sigo free model"))).toBe(false);
    expect(root.container.queryAll((n) => n.props.testID === "models-add-key-form")).toHaveLength(
      0,
    );

    // Tapping Anthropic key quick pick opens AddProviderSheet directly on connect Anthropic.
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "models-quick-pick-anthropic")[0]
        ?.props.onPress();
    });
    expect(sheetPresent).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: "env_local",
        initialStep: "connect",
        initialProviderId: "anthropic",
      }),
    );
  });

  it("groups connected coding plans and providers per computer, shows live balances and used-by Bots, and hides Add provider for offline computers", async () => {
    const computers = [
      makeComputer("env_local", "leendeMacBook-Pro", true),
      makeComputer("env_cloud", "Cloud computer", true),
      makeComputer("env_offline", "ziyideMacBook-Pro", false),
    ];

    overviewsByEnv.set(
      "env_local",
      baseOverview({
        environmentId: "env_local",
        codingPlans: [
          {
            codingPlan: "codex",
            displayName: "Codex",
            readiness: { state: "ready", codingPlan: "codex", fix: null, checkedAt: 1000 },
          },
          {
            codingPlan: "claude-code",
            displayName: "Claude Code",
            readiness: {
              state: "sign_in_required",
              codingPlan: "claude-code",
              fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
              checkedAt: 1000,
            },
          },
        ],
        credentials: [ANTHROPIC_OK, OPENROUTER_OK],
        botModels: [
          {
            botId: "bot_juno",
            brain: {
              mode: "subscription_cli",
              provider: "codex-app-server",
              modelId: "gpt-5-codex",
              cliKind: "codex",
            },
            routineCheap: {
              mode: "subscription_cli",
              provider: "codex-app-server",
              modelId: "gpt-5-codex",
              cliKind: "codex",
            },
            updatedAt: 1000,
          },
          {
            botId: "bot_iris",
            brain: {
              mode: "byok_api",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              credentialId: "cred_anth",
            },
            routineCheap: {
              mode: "byok_api",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              credentialId: "cred_anth",
            },
            updatedAt: 1000,
          },
          {
            botId: "bot_atlas",
            brain: {
              mode: "byok_api",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              credentialId: "cred_anth",
            },
            routineCheap: {
              mode: "byok_api",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              credentialId: "cred_anth",
            },
            updatedAt: 1000,
          },
          {
            botId: "bot_nova",
            brain: {
              mode: "byok_api",
              provider: "openrouter",
              modelId: "anthropic/claude-sonnet-4-6",
              credentialId: "cred_or",
            },
            routineCheap: {
              mode: "byok_api",
              provider: "openrouter",
              modelId: "anthropic/claude-sonnet-4-6",
              credentialId: "cred_or",
            },
            updatedAt: 1000,
          },
        ],
      }),
    );

    overviewsByEnv.set(
      "env_cloud",
      baseOverview({
        environmentId: "env_cloud",
        credentials: [DEEPSEEK_OK],
        botModels: [
          {
            botId: "bot_scout",
            brain: {
              mode: "byok_api",
              provider: "deepseek",
              modelId: "deepseek-chat",
              credentialId: "cred_ds",
            },
            routineCheap: {
              mode: "byok_api",
              provider: "deepseek",
              modelId: "deepseek-chat",
              credentialId: "cred_ds",
            },
            updatedAt: 1000,
          },
        ],
      }),
    );

    balancesByCredId.set("cred_or", {
      credentialId: "cred_or",
      provider: "openrouter",
      status: "available",
      currency: "USD",
      amount: 12.4,
      formatted: "$12.40 left",
    });
    balancesByCredId.set("cred_ds", {
      credentialId: "cred_ds",
      provider: "deepseek",
      status: "available",
      currency: "CNY",
      amount: 86.2,
      formatted: "¥86.20 left",
    });

    const client = createTestQueryClient();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(ModelsScreen, {
            service: new URL("https://sigo.test"),
            computers,
          }),
        ),
      );
    });
    await flush();
    await flush();

    const texts = allTexts(root);
    expect(texts).toContain("leendeMacBook-Pro");
    expect(texts).toContain("Cloud computer");
    expect(texts).toContain("ziyideMacBook-Pro · offline");
    expect(texts).toContain("Ready · used by Juno");
    expect(texts).toContain("Sign in required");
    expect(texts).toContain("Working · ••••4f2a · Atlas, Iris");
    expect(texts).toContain("Working · $12.40 left · Nova");
    expect(texts).toContain("Working · ¥86.20 left · Scout");
    expect(texts).toContain("Offline. Its providers show when it reconnects.");

    // Online computers have Add provider button; offline computer does NOT.
    expect(
      root.container.queryAll((n) => n.props.testID === "models-add-provider-env_local"),
    ).toHaveLength(1);
    expect(
      root.container.queryAll((n) => n.props.testID === "models-add-provider-env_cloud"),
    ).toHaveLength(1);
    expect(
      root.container.queryAll((n) => n.props.testID === "models-add-provider-env_offline"),
    ).toHaveLength(0);
  });

  it("renders attention repair actions (Replace, Add credit, Sign in) and executes Replace and Disconnect end-to-end", async () => {
    const computers = [makeComputer("env_local", "leendeMacBook-Pro", true)];
    overviewsByEnv.set(
      "env_local",
      baseOverview({
        environmentId: "env_local",
        codingPlans: [
          {
            codingPlan: "codex",
            displayName: "Codex",
            readiness: { state: "ready", codingPlan: "codex", fix: null, checkedAt: 1000 },
          },
          {
            codingPlan: "claude-code",
            displayName: "Claude Code",
            readiness: {
              state: "sign_in_required",
              codingPlan: "claude-code",
              fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
              checkedAt: 1000,
            },
          },
        ],
        credentials: [
          { ...ANTHROPIC_OK, status: "invalid_key", verifiedAt: null },
          { ...OPENROUTER_OK, status: "out_of_credit" },
        ],
        botModels: [
          {
            botId: "bot_iris",
            brain: {
              mode: "byok_api",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              credentialId: "cred_anth",
            },
            routineCheap: {
              mode: "byok_api",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              credentialId: "cred_anth",
            },
            updatedAt: 1000,
          },
        ],
      }),
    );

    const onOpenTerminal = vi.fn();
    const client = createTestQueryClient();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(ModelsScreen, {
            service: new URL("https://sigo.test"),
            computers,
            onOpenTerminal,
          }),
        ),
      );
    });
    await flush();

    const texts = allTexts(root);
    expect(texts).toContain("Key rejected · ••••4f2a");
    expect(texts).toContain("Replace");
    expect(texts).toContain("Out of credit · ••••91d0");
    expect(texts).toContain("Add credit");
    expect(texts).toContain("Sign in");

    // 1. Add credit opens provider usageUrl.
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "models-row-action-cred:cred_or")[0]
        ?.props.onPress();
    });
    expect(openUrl).toHaveBeenCalledWith(expect.stringContaining("openrouter.ai"));

    // 2. Sign in opens coding plan terminal.
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "models-row-action-plan:claude-code")[0]
        ?.props.onPress();
    });
    await flush();
    expect(onOpenTerminal).toHaveBeenCalledWith(
      { environmentId: "env_local", coreId: "core_1", address: "t-sign-in" },
      "Sign in to Claude Code",
    );

    // 3. Tapping Replace opens AddProviderSheet directly in replace step and replaces the key.
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "models-row-action-cred:cred_anth")[0]
        ?.props.onPress();
    });
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "add-provider-key-input")[0]
        ?.props.onChangeText("sk-ant-api03-new-88bb");
    });
    await act(async () => {
      root.container.queryAll((n) => n.props.testID === "add-provider-submit")[0]?.props.onPress();
    });
    await flush();

    expect(
      postRequests.find((r) => r.path === "/api/models/credentials/replace")?.body,
    ).toMatchObject({
      credentialId: "cred_anth",
      apiKey: "sk-ant-api03-new-88bb",
    });

    // 4. Now on manage step -> Disconnect -> confirm sends replacement model.
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "add-provider-disconnect-trigger")[0]
        ?.props.onPress();
    });
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "add-provider-disconnect-confirm")[0]
        ?.props.onPress();
    });
    await flush();

    expect(postRequests.find((r) => r.path === "/api/models/credentials/disconnect")?.body).toEqual(
      {
        credentialId: "cred_anth",
        replacement: {
          mode: "subscription_cli",
          provider: "codex-app-server",
          modelId: "gpt-5-codex",
          cliKind: "codex",
        },
      },
    );
  });
});
