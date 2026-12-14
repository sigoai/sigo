import { ModelAccessRequestError } from "@sigo/model-access/client";
import type {
  ConnectModelCredentialRequest,
  ProviderProbeErrorCode,
} from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CODING_PLANS,
  allTexts,
  collectText,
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
  relayConnectionFor: () => ({ id: "env-key" }),
}));

vi.mock("../../environment-api.ts", () => ({
  createMobileBotTransport: () => ({
    postJson: (path: string, body: Record<string, unknown>) => transport.postJson(path, body),
  }),
}));

const { AddProviderSheet } = await import("./add-provider-sheet.tsx");

beforeEach(() => {
  clipboardRead.mockReset();
  openUrl.mockReset();
  transport.reset();
});

describe("mobile AddProviderSheet (IOSAddProvider, SIGO-808)", () => {
  it("walks through list -> paste -> wrongProvider switch -> invalid_key -> valid key -> connected model change", async () => {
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
            onOpenTerminal: vi.fn(),
          }),
        ),
      );
    });

    // 1. Grouped provider list with secure-channel explanation.
    const listTexts = allTexts(root);
    expect(listTexts).toContain("Add provider");
    expect(listTexts).toContain("Coding plans");
    expect(listTexts).toContain("API keys");
    expect(listTexts).toContain("Self-hosted");
    expect(
      listTexts.some((t) =>
        t.includes(
          "Keys go to that computer through Sigo’s secure channel, never to Sigo’s servers.",
        ),
      ),
    ).toBe(true);

    // 2. Tap Anthropic -> connect step with disabled submit, Paste button, and E2E footnote.
    const anthropicRow = root.container.queryAll(
      (node) => node.props.testID === "add-provider-row-anthropic",
    )[0];
    await act(async () => anthropicRow?.props.onPress());

    const connectTexts = allTexts(root);
    expect(connectTexts).toContain("Connect Anthropic");
    expect(connectTexts).toContain("Get a key on console.anthropic.com");
    expect(
      connectTexts.some(
        (t) =>
          t.includes("Keys stay encrypted on leendeMacBook-Pro") &&
          t.includes("Sigo's servers never see them"),
      ),
    ).toBe(true);

    const submitBeforeFill = root.container.queryAll(
      (node) => node.props.testID === "add-provider-submit",
    )[0];
    expect(submitBeforeFill?.props.disabled).toBe(true);

    // 3. Tap Paste with an OpenRouter key -> wrongProvider banner appears, submit stays disabled.
    clipboardRead.mockResolvedValueOnce("sk-or-v1-test-openrouter-91d0");
    const pasteBtn = root.container.queryAll(
      (node) => node.props.testID === "add-provider-paste",
    )[0];
    await act(async () => pasteBtn?.props.onPress());
    await flush();

    const wrongTexts = allTexts(root);
    expect(wrongTexts.some((t) => t.includes("This looks like an OpenRouter key."))).toBe(true);
    const submitWrong = root.container.queryAll(
      (node) => node.props.testID === "add-provider-submit",
    )[0];
    expect(submitWrong?.props.disabled).toBe(true);

    // 4. Tap Switch -> switches to OpenRouter with key intact and submit enabled.
    const switchBtn = root.container.queryAll(
      (node) => node.props.testID === "add-provider-switch",
    )[0];
    await act(async () => switchBtn?.props.onPress());
    expect(allTexts(root)).toContain("Connect OpenRouter");
    expect(
      root.container.queryAll((node) => node.props.testID === "add-provider-submit")[0]?.props
        .disabled,
    ).toBe(false);

    // 5. Go back and select Anthropic again, submit invalid key -> danger helper error.
    const backBtn = root.container.queryAll((node) => node.props.testID === "add-provider-back")[0];
    await act(async () => backBtn?.props.onPress());
    const anthropicAgain = root.container.queryAll(
      (node) => node.props.testID === "add-provider-row-anthropic",
    )[0];
    await act(async () => anthropicAgain?.props.onPress());

    transport.nextConnectResult = {
      ok: false,
      error: new ModelAccessRequestError("invalid_key", "Rejected", 422),
    };
    const keyInput = root.container.queryAll(
      (node) => node.props.testID === "add-provider-key-input",
    )[0];
    await act(async () => keyInput?.props.onChangeText("sk-ant-api03-bad-0000"));
    const submitInvalid = root.container.queryAll(
      (node) => node.props.testID === "add-provider-submit",
    )[0];
    await act(async () => submitInvalid?.props.onPress());
    await flush();

    const failedTexts = allTexts(root);
    expect(failedTexts.some((t) => t.includes("Anthropic didn't accept this key."))).toBe(true);
    expect(failedTexts.some((t) => t.includes("Open console"))).toBe(true);

    // 6. Replace with valid key and submit -> connected confirmation + model switcher + Done.
    transport.nextConnectResult = {
      ok: true,
      response: {
        credential: {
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
        },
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
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-key-input")[0]
        ?.props.onChangeText("sk-ant-api03-valid-4f2a");
    });
    await act(async () => {
      root.container
        .queryAll((node) => node.props.testID === "add-provider-submit")[0]
        ?.props.onPress();
    });
    await flush();

    const connectCall = transport.postRequests.filter(
      (r) => r.path === "/api/models/credentials/connect",
    )[1];
    expect(connectCall?.body as unknown as ConnectModelCredentialRequest).toEqual({
      provider: "anthropic",
      apiKey: "sk-ant-api03-valid-4f2a",
      modelId: "claude-sonnet-4-6",
      botId: "bot_iris",
    });

    const connectedTexts = allTexts(root);
    expect(connectedTexts).toContain("Anthropic connected");
    expect(connectedTexts).toContain(
      "The key works on leendeMacBook-Pro. Iris now thinks with Claude Sonnet 4.6.",
    );
    expect(connectedTexts).toContain("Model for Iris");

    // Pick another curated model right from connected screen.
    const modelPicker = root.container.queryAll(
      (node) => node.props.testID === "add-provider-model-picker",
    )[0];
    await act(async () => modelPicker?.props.onPress());
    const opusOption = root.container.queryAll(
      (node) => node.props.testID === "add-provider-model-option-claude-opus-4-6",
    )[0];
    await act(async () => opusOption?.props.onPress());
    await flush();

    expect(
      transport.postRequests.find((r) => r.path === "/api/models/slots/update")?.body,
    ).toMatchObject({
      botId: "bot_iris",
      brain: {
        mode: "byok_api",
        provider: "anthropic",
        modelId: "claude-opus-4-6",
        credentialId: "cred_anth_1",
      },
    });

    const doneBtn = root.container.queryAll((node) => node.props.testID === "add-provider-done")[0];
    await act(async () => doneBtn?.props.onPress());
    expect(controller.cancel).toHaveBeenCalled();
  });

  it.each<readonly [ProviderProbeErrorCode, string, string | null]>([
    ["invalid_key", "Anthropic didn't accept this key.", "Open console"],
    ["out_of_credit", "This key has no credit left.", "Add credit"],
    ["rate_limited", "Anthropic is busy with this key.", "Try again"],
    ["model_unavailable", "This key can't use Claude Sonnet 4.6.", "Pick a model"],
    ["tool_unsupported", "Claude Sonnet 4.6 answered without calling tools.", null],
    ["network_error", "Couldn't reach api.anthropic.com.", "Try again"],
  ])(
    "renders normalized helper error for %s and preserves failure semantics",
    async (errorCode, expectedTitle, expectedAction) => {
      transport.nextConnectResult = {
        ok: false,
        error: new ModelAccessRequestError(errorCode, "Probe failed", 422),
      };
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
              initialProviderId: "anthropic",
              codingPlans: CODING_PLANS,
              credentials: [],
              onOpenTerminal: vi.fn(),
            }),
          ),
        );
      });

      await act(async () => {
        root.container
          .queryAll((node) => node.props.testID === "add-provider-key-input")[0]
          ?.props.onChangeText("sk-ant-api03-probe-test-4f2a");
      });
      await act(async () => {
        root.container
          .queryAll((node) => node.props.testID === "add-provider-submit")[0]
          ?.props.onPress();
      });
      await flush();

      const texts = allTexts(root);
      expect(texts.some((t) => t.includes(expectedTitle))).toBe(true);
      const actionTexts = root.container
        .queryAll((node) => node.props.testID === "add-provider-error-action")
        .map(collectText);
      expect(actionTexts).toEqual(expectedAction === null ? [] : [expectedAction]);
    },
  );
});
