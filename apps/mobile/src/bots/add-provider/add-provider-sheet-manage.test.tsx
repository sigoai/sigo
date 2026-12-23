import { ModelAccessRequestError } from "@sigo/model-access/client";
import type { ModelCredentialSummary, ModelSlotConfig } from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CODING_PLANS,
  allTexts,
  createAddProviderTransportHarness,
  flush,
  mockController,
} from "./testing/add-provider-sheet-fixtures.ts";

const clipboardRead = vi.fn<() => Promise<string>>();
const openUrl = vi.fn<(url: string) => Promise<void>>();
const transport = createAddProviderTransportHarness();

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
  getStringAsync: clipboardRead,
}));

vi.mock("../../platform/theme/useThemeColors.ts", () => ({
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

vi.mock("../../ui/index.ts", async () => {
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
  };
});

vi.mock("../../environment/relay.ts", () => ({
  relayConnectionFor: () => ({ id: "env-key", rpc: transport.rpc }),
}));

const { AddProviderSheet } = await import("./add-provider-sheet.tsx");

beforeEach(() => {
  clipboardRead.mockReset();
  openUrl.mockReset();
  transport.reset();
});

describe("mobile AddProviderSheet manage, replace, disconnect, and custom steps (SIGO-809)", () => {
  const EXISTING_ANTHROPIC: ModelCredentialSummary = {
    id: "cred_anth_1",
    environmentId: "env_local",
    provider: "anthropic",
    mode: "byok_api",
    keyLast4: "4f2a",
    status: "ok",
    checkedAt: Date.now() - 120_000,
    protocol: "anthropic-messages",
    createdAt: Date.now() - 300_000,
    updatedAt: Date.now() - 120_000,
  };

  const BOTS = [
    { id: "bot_iris", name: "Iris" },
    { id: "bot_atlas", name: "Atlas" },
  ] as const;

  const BOT_MODELS: readonly ModelSlotConfig[] = [
    {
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
    {
      botId: "bot_atlas",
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
  ];

  it("manages a connected key: shows facts, rechecks, replaces atomically (failure preserves old key, success updates), and disconnects with replacement model", async () => {
    const controller = mockController();
    const client = createTestQueryClient();
    const root = createRoot();

    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(AddProviderSheet, {
            controller,
            service: new URL("https://sigo.example"),
            environmentId: "env_local",
            computerName: "leendeMacBook-Pro",
            initialStep: "manage",
            initialProviderId: "anthropic",
            initialCredentialId: "cred_anth_1",
            codingPlans: CODING_PLANS,
            credentials: [EXISTING_ANTHROPIC],
            bots: BOTS,
            botModels: BOT_MODELS,
          }),
        ),
      );
    });

    // 1. Manage step displays facts and actions.
    const manageTexts = allTexts(root);
    expect(manageTexts).toContain("Anthropic");
    expect(manageTexts).toContain("••••4f2a");
    expect(manageTexts).toContain("api.anthropic.com");
    expect(manageTexts).toContain("Atlas, Iris");
    expect(manageTexts).toContain("Check again");
    expect(manageTexts).toContain("Check usage on console.anthropic.com");
    expect(manageTexts).toContain("Disconnect");
    expect(manageTexts).toContain("Replace key");

    // 2. Check again calls RecheckCredential and reports failures inline.
    transport.nextRecheckResult = {
      ok: true,
      response: {
        ok: false,
        errorCode: "rate_limited",
        credential: EXISTING_ANTHROPIC,
      },
    };
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-check-again")[0]
        ?.props.onPress();
    });
    await flush();

    expect(transport.postRequests.find((r) => r.method === "RecheckCredential")?.body).toEqual({
      credentialId: "cred_anth_1",
    });
    expect(allTexts(root).some((t) => t.includes("Anthropic is busy with this key."))).toBe(true);

    // 3. Replace key -> failure keeps old key intact and stays in replace mode.
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-replace-trigger")[0]
        ?.props.onPress();
    });
    expect(allTexts(root)).toContain("Current key");
    expect(allTexts(root)).toContain("••••4f2a");

    transport.nextReplaceResult = {
      ok: false,
      error: new ModelAccessRequestError("invalid_key", "Rejected", 422),
    };
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-key-input")[0]
        ?.props.onChangeText("sk-ant-api03-invalid-0000");
    });
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-submit")[0]
        ?.props.onPress();
    });
    await flush();

    expect(allTexts(root).some((t) => t.includes("Anthropic didn't accept this key."))).toBe(true);
    expect(allTexts(root)).toContain("••••4f2a");

    // 4. Replace key -> success calls ReplaceCredential and returns to manage with new last4.
    transport.nextReplaceResult = {
      ok: true,
      response: {
        credential: {
          ...EXISTING_ANTHROPIC,
          keyLast4: "99aa",
          updatedAt: Date.now(),
        },
      },
    };
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-key-input")[0]
        ?.props.onChangeText("sk-ant-api03-fresh-99aa");
    });
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-submit")[0]
        ?.props.onPress();
    });
    await flush();

    const replaceCalls = transport.postRequests.filter((r) => r.method === "ReplaceCredential");
    expect(replaceCalls).toHaveLength(2);
    expect(replaceCalls[1]?.body).toMatchObject({
      credentialId: "cred_anth_1",
      apiKey: "sk-ant-api03-fresh-99aa",
    });
    expect(allTexts(root)).toContain("••••99aa");

    // 5. Disconnect -> names Iris and Atlas, allows choosing replacement model, sends disconnect over transport.
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-disconnect-trigger")[0]
        ?.props.onPress();
    });

    const disconnectTexts = allTexts(root);
    expect(disconnectTexts).toContain("Disconnect Anthropic?");
    expect(
      disconnectTexts.some((t) =>
        t.includes("Atlas and Iris use it; choose what they think with instead."),
      ),
    ).toBe(true);

    // Open replacement picker and select Codex explicitly.
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-replacement-picker")[0]
        ?.props.onPress();
    });
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-replacement-option-plan:codex")[0]
        ?.props.onPress();
    });
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-disconnect-confirm")[0]
        ?.props.onPress();
    });
    await flush();

    expect(transport.postRequests.find((r) => r.method === "DisconnectCredential")?.body).toEqual({
      credentialId: "cred_anth_1",
      replacement: {
        mode: "subscription_cli",
        provider: "codex-app-server",
        modelId: "default",
        cliKind: "codex",
      },
    });
    expect(controller.cancel).toHaveBeenCalled();
  });

  it("blocks Disconnect when affected Bots have no replacement model available", async () => {
    const controller = mockController();
    const client = createTestQueryClient();
    const root = createRoot();

    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(AddProviderSheet, {
            controller,
            service: new URL("https://sigo.example"),
            environmentId: "env_local",
            computerName: "leendeMacBook-Pro",
            initialStep: "disconnect",
            initialProviderId: "anthropic",
            initialCredentialId: "cred_anth_1",
            codingPlans: [],
            credentials: [EXISTING_ANTHROPIC],
            bots: BOTS,
            botModels: BOT_MODELS,
          }),
        ),
      );
    });

    const confirmBtn = root.container.queryAll(
      (node) => node.props.testID === "add-provider-disconnect-confirm",
    )[0];
    expect(confirmBtn?.props.disabled).toBe(true);
    expect(
      allTexts(root).some((t) =>
        t.includes("Connect another provider or sign in to a coding plan on leendeMacBook-Pro"),
      ),
    ).toBe(true);
  });

  it("discovers models and connects a custom OpenAI/Anthropic endpoint inline", async () => {
    const controller = mockController();
    const client = createTestQueryClient();
    const root = createRoot();

    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(AddProviderSheet, {
            controller,
            service: new URL("https://sigo.example"),
            environmentId: "env_local",
            computerName: "leendeMacBook-Pro",
            botId: "bot_iris",
            botName: "Iris",
            codingPlans: CODING_PLANS,
            credentials: [],
          }),
        ),
      );
    });

    // Tap Custom endpoint row -> enters connect-custom inline.
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-row-custom")[0]
        ?.props.onPress();
    });
    expect(allTexts(root)).toContain("Custom endpoint");

    const { Alert } = await import("react-native");
    // An empty or blocked clipboard says what to do instead of leaving Paste silent.
    const paste = async () =>
      act(async () => {
        root.container
          .queryAll((node) => node.props.testID === "custom-endpoint-paste")[0]
          ?.props.onPress();
      });
    clipboardRead.mockResolvedValueOnce("  ");
    await paste();
    expect(Alert.alert).toHaveBeenLastCalledWith("Nothing to paste", "Copy the API key first.");
    clipboardRead.mockRejectedValueOnce(new Error("Denied"));
    await paste();
    expect(Alert.alert).toHaveBeenLastCalledWith(
      "Could not read the clipboard",
      "Paste into the field instead.",
    );

    // Load needs an HTTPS address, so it waits for one.
    const load = () =>
      root.container.queryAll((node) => node.props.testID === "custom-endpoint-refresh")[0];
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "custom-endpoint-base-url")[0]
        ?.props.onChangeText("http://localhost:11434/v1");
    });
    expect(load()?.props.disabled).toBe(true);
    expect(allTexts(root)).toContain("Enter an address that starts with https:// to load models.");

    // Enter HTTPS Base URL and blur -> discovers models.
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "custom-endpoint-base-url")[0]
        ?.props.onChangeText("https://llm.internal.example.com/v1");
    });
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "custom-endpoint-base-url")[0]
        ?.props.onBlur();
    });
    await flush();

    expect(transport.postRequests.find((r) => r.method === "DiscoverCustomModels")?.body).toEqual({
      baseUrl: "https://llm.internal.example.com/v1",
      protocol: "openai-completions",
    });
    const discoveredTexts = allTexts(root);
    expect(discoveredTexts).toContain("qwen2.5-coder:32b");
    expect(discoveredTexts).toContain("llama3.3:70b");

    // Pick second model and submit -> calls ConnectCustomEndpoint and shows done step.
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "custom-endpoint-model-llama3.3:70b")[0]
        ?.props.onPress();
    });
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "custom-endpoint-submit")[0]
        ?.props.onPress();
    });
    await flush();

    expect(transport.postRequests.find((r) => r.method === "ConnectCustomEndpoint")?.body).toEqual({
      baseUrl: "https://llm.internal.example.com/v1",
      protocol: "openai-completions",
      modelId: "llama3.3:70b",
      botId: "bot_iris",
    });
    expect(allTexts(root)).toContain("llm.internal.example.com connected");
  });

  it("manages, replaces key on, and disconnects a connected custom endpoint", async () => {
    const customCred = {
      id: "cred_custom_1",
      environmentId: "env_local",
      provider: "custom" as const,
      mode: "custom_https" as const,
      baseUrl: "https://llm.internal.example.com/v1",
      keyLast4: "",
      status: "ok" as const,
      checkedAt: Date.now() - 60_000,
      protocol: "anthropic-messages" as const,
      createdAt: 1,
      updatedAt: 1,
    };
    transport.nextReplaceResult = {
      ok: true,
      response: { credential: { ...customCred, keyLast4: "4321" } },
    };
    transport.nextDisconnectResult = {
      ok: true,
      response: { deleted: true, credentialId: customCred.id, updatedBotIds: ["bot_iris"] },
    };
    const client = createTestQueryClient();
    const root = createRoot();
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(AddProviderSheet, {
            controller: mockController(),
            service: new URL("https://sigo.example"),
            environmentId: "env_local",
            computerName: "leendeMacBook-Pro",
            codingPlans: CODING_PLANS,
            credentials: [customCred],
            bots: [{ id: "bot_iris", name: "Iris" }],
            botModels: [
              {
                botId: "bot_iris",
                brain: {
                  mode: "custom_https",
                  provider: "custom",
                  modelId: "llama3.3:70b",
                  credentialId: customCred.id,
                },
                routineCheap: {
                  mode: "custom_https",
                  provider: "custom",
                  modelId: "llama3.3:70b",
                  credentialId: customCred.id,
                },
                updatedAt: 1,
              },
            ],
            initialStep: "manage",
            initialProviderId: "custom",
            initialCredentialId: customCred.id,
          }),
        ),
      );
    });
    await flush();

    const manageTexts = allTexts(root);
    expect(manageTexts).toContain("llm.internal.example.com");
    expect(manageTexts).toContain("https://llm.internal.example.com/v1");
    expect(manageTexts).toContain("Anthropic API");
    expect(manageTexts).toContain("Optional / None");

    // Replace key flow on custom endpoint.
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-replace-trigger")[0]
        ?.props.onPress();
    });
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-key-input")[0]
        ?.props.onChangeText("sk-custom-rotated-4321");
    });
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-submit")[0]
        ?.props.onPress();
    });
    await flush();

    expect(transport.postRequests.find((r) => r.method === "ReplaceCredential")?.body).toEqual({
      credentialId: "cred_custom_1",
      apiKey: "sk-custom-rotated-4321",
    });

    // Disconnect flow on custom endpoint.
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-disconnect-trigger")[0]
        ?.props.onPress();
    });
    expect(allTexts(root)).toContain("Disconnect llm.internal.example.com?");
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-disconnect-confirm")[0]
        ?.props.onPress();
    });
    await flush();

    expect(
      transport.postRequests.find((r) => r.method === "DisconnectCredential")?.body,
    ).toMatchObject({
      credentialId: "cred_custom_1",
    });
  });
});
