import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import type { ModelAccessOverviewResponse } from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { Alert } from "react-native";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requests: Array<{ method: string; body: Record<string, unknown> }> = [];
const sheetPresent = vi.fn();
const sheetCancel = vi.fn();
let overview: ModelAccessOverviewResponse;
let failOverview = false;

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
    Linking: { openURL: vi.fn() },
    AppState: { addEventListener: () => ({ remove() {} }) },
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
    accent: "#7c8cff",
    danger: "#ff4d4f",
    statusAttention: "#f59e0b",
    statusDone: "#22c55e",
    statusDoneDim: "#113322",
    surfaceCard: "#18181b",
    surfaceGrouped: "#09090b",
    fillKey: "#27272a",
    fillFaint: "#1f1f23",
    fillStrong: "#3f3f46",
    lineHair: "#27272a",
    lineControl: "#52525b",
  }),
}));

vi.mock("../ui/index.ts", async () => {
  const { createElement: h } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    h(name, props, props.children as never);
  return {
    Button: host("Button"),
    Icon: host("Icon"),
    Spinner: host("Spinner"),
    Sheet: ({ children, testID }: { children?: ReactNode; testID?: string }) =>
      h("Sheet", { testID }, children),
    SheetScrollView: host("SheetScrollView"),
    useSheet: () => ({
      present: sheetPresent,
      resolve: vi.fn(),
      cancel: sheetCancel,
      isOpen: false,
    }),
  };
});

let failUpdateSlots = false;
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => ({
    id: "env-key",
    rpc: createFakeRpcClient(({ method, input: body }) => {
      requests.push({ method, body });
      if (method === "GetOverview") {
        if (failOverview) throw new Error("Network unavailable");
        return overview;
      }
      if (method === "StartCodingPlanSignIn") {
        return {
          terminal: { coreId: "core_1", terminalId: "t-sign-in" },
          command: "claude auth login",
        };
      }
      if (method === "DetectCliAgents") {
        return { detectedClis: [], recommendedCodingCli: "claude-code" };
      }
      if (failUpdateSlots) throw new Error("Network unavailable");
      return {
        slots: { botId: "bot_1", brain: body["brain"], routineCheap: body["brain"], updatedAt: 1 },
        readiness: { state: "ready", fix: null, checkedAt: 1 },
      };
    }),
  }),
}));

const { BotModelSection } = await import("./bot-model-section.tsx");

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

beforeEach(() => {
  requests.length = 0;
  sheetPresent.mockReset();
  sheetCancel.mockReset();
});

describe("mobile Bot settings, Bot model section (IOSBotChat sheet=settings, ADR-0070)", () => {
  const onOpenTerminal = vi.fn();

  it("renders a single radio list without mode tabs, opens Add provider directly, and signs in to a coding plan", async () => {
    overview = {
      environmentId: "env_local",
      credentials: [],
      detectedClis: [],
      codingPlans: [
        {
          codingPlan: "claude-code",
          displayName: "Claude Code",
          readiness: {
            state: "sign_in_required",
            codingPlan: "claude-code",
            fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
            checkedAt: Date.now(),
          },
        },
        {
          codingPlan: "codex",
          displayName: "Codex",
          readiness: {
            state: "not_found",
            codingPlan: "codex",
            fix: { kind: "install", codingPlan: "codex", guideUrl: "https://example.com/codex" },
            checkedAt: Date.now(),
          },
        },
      ],
      readiness: { state: "no_model", fix: { kind: "open_model_settings" }, checkedAt: Date.now() },
      quotaWindows: [],
    };
    const client = createTestQueryClient();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(BotModelSection, {
            service: new URL("https://sigo.example"),
            environmentId: "env_local",
            botId: "bot_1",
            botName: "Iris",
            computerLabel: "this computer",
            onOpenTerminal,
          }),
        ),
      );
    });
    await flush();

    const texts = allTexts(root);
    // No 3-way Segmented control and no retired desktop-only message.
    expect(root.container.queryAll((node) => node.props.testID === "bot-model-type")).toHaveLength(
      0,
    );
    expect(texts.some((text) => text.includes("Add an API key in Sigo on a computer"))).toBe(false);

    expect(texts).toContain("Coding plans");
    expect(texts).toContain("API keys");
    expect(texts).toContain("Add provider");
    expect(texts).toContain("Sign in required");
    expect(texts).toContain("Not found");
    expect(texts).toContain(
      "Nothing on this computer can answer yet. Sign in to a coding plan, or add a provider with your API key.",
    );
    expect(
      texts.some(
        (text) =>
          text.startsWith("Coding plans checked on this computer just now.") &&
          text.includes("API keys stay on that computer. Routines use the same model."),
      ),
    ).toBe(true);

    const buttons = root.container.queryAll((node) => node.type === "Button").map(collectText);
    expect(buttons).toEqual(["Sign in", "Install guide"]);
    expect(requests.some((request) => request.method === "DetectCliAgents")).toBe(true);

    // Selecting Codex updates the Bot slot.
    const codex = root.container.queryAll(
      (node) =>
        node.props.accessibilityRole === "radio" && node.props.accessibilityLabel === "Codex",
    )[0];
    await act(async () => codex?.props.onPress());
    expect(requests.find((request) => request.method === "UpdateSlots")?.body).toMatchObject({
      botId: "bot_1",
      brain: { mode: "subscription_cli", cliKind: "codex", provider: "codex-app-server" },
    });

    // A switch that does not land says so.
    failUpdateSlots = true;
    await act(async () => codex?.props.onPress());
    await flush();
    failUpdateSlots = false;
    expect(Alert.alert).toHaveBeenCalledWith(
      "Could not switch the Bot model",
      "Check the connection to this Bot and try again.",
    );

    // Sign in opens the terminal on the Bot's computer.
    const signIn = root.container.queryAll(
      (node) => node.type === "Button" && collectText(node) === "Sign in",
    )[0];
    await act(async () => signIn?.props.onPress());
    await flush();
    expect(requests.find((request) => request.method === "StartCodingPlanSignIn")?.body).toEqual({
      codingPlan: "claude-code",
    });
    expect(onOpenTerminal).toHaveBeenCalledWith(
      { environmentId: "env_local", coreId: "core_1", terminalId: "t-sign-in" },
      "Sign in to Claude Code",
    );

    // Tapping Add provider presents the AddProviderSheet directly from Bot settings.
    const addProvider = root.container.queryAll(
      (node) => node.props.testID === "bot-model-add-provider",
    )[0];
    await act(async () => addProvider?.props.onPress());
    expect(sheetPresent).toHaveBeenCalledTimes(1);
  });

  it("shows the inline curated model picker under a selected API key and updates the slot model", async () => {
    overview = {
      environmentId: "env_local",
      credentials: [
        {
          id: "cred_anth_1",
          environmentId: "env_local",
          provider: "anthropic",
          mode: "byok_api",
          keyLast4: "4f2a",
          status: "ok",
          checkedAt: Date.UTC(2026, 11, 12),
          protocol: "anthropic-messages",
          createdAt: Date.UTC(2026, 11, 12),
          updatedAt: Date.UTC(2026, 11, 12),
        },
      ],
      detectedClis: [],
      codingPlans: [
        {
          codingPlan: "codex",
          displayName: "Codex",
          readiness: { state: "ready", codingPlan: "codex", fix: null, checkedAt: Date.now() },
        },
      ],
      botModel: {
        botId: "bot_1",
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
      readiness: {
        state: "ready",
        credentialId: "cred_anth_1",
        fix: null,
        checkedAt: Date.now(),
      },
      quotaWindows: [],
    };
    const client = createTestQueryClient();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(BotModelSection, {
            service: new URL("https://sigo.example"),
            environmentId: "env_local",
            botId: "bot_1",
            botName: "Iris",
            computerLabel: "the cloud computer",
            onOpenTerminal,
          }),
        ),
      );
    });
    await flush();

    const texts = allTexts(root);
    expect(texts).toContain("Anthropic");
    expect(texts.some((t) => t.startsWith("API key ••••4f2a"))).toBe(true);
    expect(texts).toContain("Model");
    expect(texts).toContain("Claude Sonnet 4.6");

    // Open inline model picker and pick Claude Opus 4.6.
    const picker = root.container.queryAll(
      (node) => node.props.testID === "bot-model-picker-cred_anth_1",
    )[0];
    await act(async () => picker?.props.onPress());
    const opus = root.container.queryAll(
      (node) => node.props.testID === "bot-model-option-claude-opus-4-6",
    )[0];
    await act(async () => opus?.props.onPress());

    expect(requests.find((request) => request.method === "UpdateSlots")?.body).toEqual({
      botId: "bot_1",
      brain: {
        mode: "byok_api",
        provider: "anthropic",
        modelId: "claude-opus-4-6",
        credentialId: "cred_anth_1",
      },
    });
  });

  it("shows Key rejected with Replace key action and hides the model picker when the selected key was rejected", async () => {
    overview = {
      environmentId: "env_local",
      credentials: [
        {
          id: "cred_anth_1",
          environmentId: "env_local",
          provider: "anthropic",
          mode: "byok_api",
          keyLast4: "4f2a",
          status: "invalid_key",
          checkedAt: Date.now(),
          protocol: "anthropic-messages",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      detectedClis: [],
      codingPlans: [
        {
          codingPlan: "codex",
          displayName: "Codex",
          readiness: { state: "ready", codingPlan: "codex", fix: null, checkedAt: Date.now() },
        },
      ],
      botModel: {
        botId: "bot_1",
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
      readiness: {
        state: "credential_rejected",
        credentialId: "cred_anth_1",
        fix: { kind: "replace_key" },
        checkedAt: Date.now(),
      },
      quotaWindows: [],
    };
    const client = createTestQueryClient();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(BotModelSection, {
            service: new URL("https://sigo.example"),
            environmentId: "env_local",
            botId: "bot_1",
            botName: "Iris",
            computerLabel: "the cloud computer",
            onOpenTerminal,
          }),
        ),
      );
    });
    await flush();

    const texts = allTexts(root);
    expect(texts).toContain("Key rejected · ••••4f2a");
    expect(
      root.container.queryAll(
        (node) => node.type === "Button" && collectText(node) === "Replace key",
      ),
    ).toHaveLength(1);
    expect(
      root.container.queryAll((node) => node.props.testID === "bot-model-picker-cred_anth_1"),
    ).toHaveLength(0);
  });

  it("shows a Try again button when overview fails to load and refetches when pressed", async () => {
    failOverview = true;
    const client = createTestQueryClient();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(BotModelSection, {
            service: new URL("https://sigo.example"),
            environmentId: "env_local",
            botId: "bot_1",
            botName: "Iris",
            computerLabel: "this computer",
            onOpenTerminal: vi.fn(),
          }),
        ),
      );
    });
    await flush();

    expect(allTexts(root)).toContain("Could not load the Bot model.");
    const retry = root.container.queryAll((node) => node.props.testID === "bot-model-retry")[0];
    expect(retry).toBeDefined();

    failOverview = false;
    overview = {
      environmentId: "env_local",
      credentials: [],
      detectedClis: [],
      codingPlans: [
        {
          codingPlan: "codex",
          displayName: "Codex",
          readiness: { state: "ready", codingPlan: "codex", fix: null, checkedAt: Date.now() },
        },
      ],
      quotaWindows: [],
    };
    await act(async () => retry?.props.onPress());
    await flush();
    expect(allTexts(root)).toContain("Codex");
  });
});
