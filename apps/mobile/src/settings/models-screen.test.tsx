import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { ModelAccessRequestError } from "@sigo/model-access/client";
import type {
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
const postRequests: Array<{ envId: string; method: string; body: Record<string, unknown> }> = [];
const overviewsByEnv = new Map<string, ModelAccessOverviewResponse>();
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

vi.mock("../platform/theme/themeState.ts", () => ({ useMobilePlatform: () => "ios" }));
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
  const { createElement: h, useEffect, useState } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    h(name, props, props.children as never);
  let mountedSheets = 0;
  return {
    ActionMenu: host("ActionMenu"),
    AgentMark: host("AgentMark"),
    Button: host("Button"),
    Callout: host("Callout"),
    FormScrollView: host("FormScrollView"),
    Icon: host("Icon"),
    Skeleton: host("Skeleton"),
    Spinner: host("Spinner"),
    Sheet: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
      useEffect(() => {
        mountedSheets += 1;
        return () => {
          mountedSheets -= 1;
        };
      }, []);
      return h("Sheet", { testID }, children);
    },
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
          // As the native sheet does: one that is not mounted yet does not open.
          if (mountedSheets === 0) return { status: "failed" as const };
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
    status: "ready",
    retry: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: (_service: URL, envId: string) => ({
    id: envId,
    rpc: createFakeRpcClient(({ method, input: body }) => {
      postRequests.push({ envId, method, body });
      if (method === "GetOverview") {
        return (
          overviewsByEnv.get(envId) ?? {
            environmentId: envId,
            credentials: [],
            detectedClis: [],
            codingPlans: [],
            botModels: [],
            readiness: { state: "no_model", fix: null, checkedAt: null },
            quotaWindows: [],
          }
        );
      }
      if (method === "GetCredentialBalance") {
        return {
          credentialId: String(body["credentialId"] ?? ""),
          provider: "anthropic",
          status: "unsupported",
        };
      }
      if (method === "ReplaceCredential") {
        if (nextReplaceFail) {
          throw new ModelAccessRequestError("invalid_key", "Rejected", 422);
        }
        return {
          credential: {
            id: String(body["credentialId"]),
            environmentId: envId,
            provider: "anthropic",
            mode: "byok_api",
            keyLast4: "88bb",
            status: "ok",
            checkedAt: 2000,
            createdAt: 1000,
            updatedAt: 2000,
          },
        };
      }
      if (method === "DisconnectCredential") {
        return {
          deleted: true,
          credentialId: String(body["credentialId"]),
          updatedBotIds: ["bot_iris", "bot_atlas"],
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
  }),
}));

const { ModelsScreen } = await import("./models-screen.tsx");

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

async function renderScreen(
  computers: readonly Computer[] | undefined,
  onOpenTerminal?: Parameters<typeof ModelsScreen>[0]["onOpenTerminal"],
) {
  const root = createRoot();
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: createTestQueryClient() },
        createElement(ModelsScreen, {
          service: new URL("https://sigo.test"),
          computers,
          onOpenTerminal,
        }),
      ),
    );
  });
  await flush();
  const all = (id: string) => root.container.queryAll((n) => n.props.testID === id);
  return {
    root,
    all,
    press: (id: string) => act(async () => all(id)[0]?.props.onPress()),
  };
}

const ANTHROPIC_OK: ModelCredentialSummary = {
  id: "cred_anth",
  environmentId: "env_local",
  provider: "anthropic",
  mode: "byok_api",
  keyLast4: "4f2a",
  status: "ok",
  checkedAt: 1000,
  createdAt: 1000,
  updatedAt: 1000,
};

const OPENROUTER_OK: ModelCredentialSummary = {
  id: "cred_or",
  environmentId: "env_local",
  provider: "openrouter",
  mode: "byok_api",
  keyLast4: "91d0",
  status: "ok",
  checkedAt: 1000,
  createdAt: 1000,
  updatedAt: 1000,
};

const DEEPSEEK_OK: ModelCredentialSummary = {
  id: "cred_ds",
  environmentId: "env_cloud",
  provider: "deepseek",
  mode: "byok_api",
  keyLast4: "1234",
  status: "ok",
  checkedAt: 1000,
  createdAt: 1000,
  updatedAt: 1000,
};

beforeEach(() => {
  openUrl.mockReset();
  postRequests.length = 0;
  overviewsByEnv.clear();
  sheetPresent.mockReset();
  nextReplaceFail = false;
});

describe("ModelsScreen (IOSModels)", () => {
  it("says what to do when no computer has a provider, and adds one", async () => {
    const { root, press } = await renderScreen([makeComputer("env_local", "MacBook Pro", true)]);
    expect(allTexts(root)).toContain("Your Bots have nothing to think with yet");
    await press("models-empty-action");
    expect(sheetPresent).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: "env_local", initialStep: "list" }),
    );
  });

  it("names the computer it waits for after a while, and waits anew when asked again", async () => {
    vi.useFakeTimers();
    try {
      overviewsByEnv.set("env_local", new Promise(() => undefined) as never);
      const root = createRoot();
      await act(async () => {
        root.render(
          createElement(
            QueryClientProvider,
            { client: createTestQueryClient() },
            createElement(ModelsScreen, {
              service: new URL("https://sigo.test"),
              computers: [makeComputer("env_local", "MacBook Pro", true)],
            }),
          ),
        );
      });
      const all = (id: string) => root.container.queryAll((n) => n.props.testID === id);
      expect(all("models-loading")).toHaveLength(1);
      expect(all("models-slow")).toHaveLength(0);
      await act(async () => vi.advanceTimersByTime(8000));
      expect(all("models-loading")).toHaveLength(1);
      expect(allTexts(root)).toContain("Still waiting for MacBook Pro");
      await act(async () => all("models-slow-action")[0]?.props.onPress());
      expect(all("models-slow")).toHaveLength(0);
      await act(async () => root.unmount());
    } finally {
      vi.useRealTimers();
    }
  });

  it("groups providers by computer, says who uses them, and asks which online computer a new one is for", async () => {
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

    const { root, all } = await renderScreen(computers);

    const texts = allTexts(root);
    expect(texts).toContain("leendeMacBook-Pro");
    expect(texts).toContain("ziyideMacBook-Pro");
    expect(texts).toContain("Used by Juno");
    expect(texts).toContain("Sign in to use your Claude plan");
    expect(texts).toContain("Used by Atlas, Iris");
    expect(texts).toContain("Used by Nova");
    expect(texts).toContain("Used by Scout");
    expect(texts).toContain("Offline");

    // A plan that works opens nothing, so its row has no chevron and is no button.
    const opening = root.container
      .queryAll((n) => n.type === "Icon" && n.props.name === "chevron-forward")
      .map((icon) => String(icon.parent?.props.testID))
      .filter((id) => id.startsWith("models-row-"));
    expect(opening.toSorted()).toEqual([
      "models-row-trigger-cred:cred_anth",
      "models-row-trigger-cred:cred_ds",
      "models-row-trigger-cred:cred_or",
      "models-row-trigger-plan:claude-code",
    ]);
    expect(all("models-row-trigger-plan:codex")[0]?.props.disabled).toBe(true);

    // One button for the page: it asks which of the two computers that are online.
    const add = all("models-add-provider");
    expect(add).toHaveLength(1);
    expect(add[0]?.props.actions).toEqual([
      { key: "env_local", label: "leendeMacBook-Pro" },
      { key: "env_cloud", label: "Cloud computer" },
    ]);
    act(() => add[0]?.props.onAction("env_cloud"));
    expect(sheetPresent).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: "env_cloud", initialStep: "list" }),
    );
  });

  it("puts what is broken first with the button that fixes it, and replaces and disconnects a key end-to-end", async () => {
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
          { ...ANTHROPIC_OK, status: "invalid_key" },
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
    const { root } = await renderScreen(computers, onOpenTerminal);

    const texts = allTexts(root);
    expect(texts).toContain("Key rejected. Iris can't answer.");
    expect(texts).toContain("No credit left.");
    expect(
      root.container
        .queryAll((n) => /^models-row-(cred|plan):/.test(String(n.props.testID)))
        .map((n) => n.props.testID),
    ).toEqual([
      "models-row-cred:cred_anth",
      "models-row-cred:cred_or",
      "models-row-plan:codex",
      "models-row-plan:claude-code",
    ]);

    // 1. Add credit opens provider usageUrl.
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "models-row-fix-cred:cred_or")[0]
        ?.props.onPress();
    });
    expect(openUrl).toHaveBeenCalledWith(expect.stringContaining("openrouter.ai"));

    // 2. A plan that waits for a sign-in opens the terminal for it.
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "models-row-trigger-plan:claude-code")[0]
        ?.props.onPress();
    });
    await flush();
    expect(onOpenTerminal).toHaveBeenCalledWith(
      { environmentId: "env_local", coreId: "core_1", terminalId: "t-sign-in" },
      "Sign in to Claude Code",
    );

    // 3. Replace key opens AddProviderSheet directly in replace step and replaces the key.
    await act(async () => {
      root.container
        .queryAll((n) => n.props.testID === "models-row-fix-cred:cred_anth")[0]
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

    expect(postRequests.find((r) => r.method === "ReplaceCredential")?.body).toMatchObject({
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

    expect(postRequests.find((r) => r.method === "DisconnectCredential")?.body).toEqual({
      credentialId: "cred_anth",
      replacement: {
        mode: "subscription_cli",
        provider: "codex-app-server",
        modelId: "default",
        cliKind: "codex",
      },
    });
  });
});
