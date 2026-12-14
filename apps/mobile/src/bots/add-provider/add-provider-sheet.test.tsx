import { ModelAccessRequestError } from "@sigo/model-access/client";
import type {
  CodingPlanReadiness,
  ConnectCustomEndpointResponse,
  ConnectModelCredentialRequest,
  ConnectModelCredentialResponse,
  CredentialBalanceResult,
  DisconnectModelCredentialResponse,
  DiscoverCustomModelsResponse,
  ModelCredentialSummary,
  ModelReadiness,
  ModelSlotConfig,
  ProviderProbeErrorCode,
  RecheckModelCredentialResponse,
  ReplaceModelCredentialResponse,
} from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SheetController } from "../../ui/index.ts";

const clipboardRead = vi.fn<() => Promise<string>>();
const openUrl = vi.fn<(url: string) => Promise<void>>();
const postRequests: Array<{ path: string; body: Record<string, unknown> }> = [];
let nextConnectResult:
  | { readonly ok: true; readonly response: ConnectModelCredentialResponse }
  | { readonly ok: false; readonly error: unknown };
let nextReplaceResult:
  | { readonly ok: true; readonly response: ReplaceModelCredentialResponse }
  | { readonly ok: false; readonly error: unknown };
let nextRecheckResult:
  | { readonly ok: true; readonly response: RecheckModelCredentialResponse }
  | { readonly ok: false; readonly error: unknown };
let nextDisconnectResult:
  | { readonly ok: true; readonly response: DisconnectModelCredentialResponse }
  | { readonly ok: false; readonly error: unknown };
let nextBalanceResult: CredentialBalanceResult;
let nextCustomDiscoverResult:
  | { readonly ok: true; readonly response: DiscoverCustomModelsResponse }
  | { readonly ok: false; readonly error: unknown };
let nextCustomConnectResult:
  | { readonly ok: true; readonly response: ConnectCustomEndpointResponse }
  | { readonly ok: false; readonly error: unknown };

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
    async postJson(path: string, body: Record<string, unknown>) {
      postRequests.push({ path, body });
      if (path === "/api/models/credentials/connect") {
        if (!nextConnectResult.ok) throw nextConnectResult.error;
        return nextConnectResult.response;
      }
      if (path === "/api/models/credentials/replace") {
        if (!nextReplaceResult.ok) throw nextReplaceResult.error;
        return nextReplaceResult.response;
      }
      if (path === "/api/models/credentials/recheck") {
        if (!nextRecheckResult.ok) throw nextRecheckResult.error;
        return nextRecheckResult.response;
      }
      if (path === "/api/models/credentials/disconnect") {
        if (!nextDisconnectResult.ok) throw nextDisconnectResult.error;
        return nextDisconnectResult.response;
      }
      if (path === "/api/models/credentials/balance") {
        return nextBalanceResult;
      }
      if (path === "/api/models/custom/models") {
        if (!nextCustomDiscoverResult.ok) throw nextCustomDiscoverResult.error;
        return nextCustomDiscoverResult.response;
      }
      if (path === "/api/models/credentials/connect-custom") {
        if (!nextCustomConnectResult.ok) throw nextCustomConnectResult.error;
        return nextCustomConnectResult.response;
      }
      if (path === "/api/models/slots/update") {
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

const { AddProviderSheet } = await import("./add-provider-sheet.tsx");

function plan(
  codingPlan: CodingPlanReadiness["codingPlan"],
  displayName: string,
  readiness: Omit<ModelReadiness, "checkedAt">,
): CodingPlanReadiness {
  return { codingPlan, displayName, readiness: { ...readiness, checkedAt: 1 } };
}

const CODING_PLANS: readonly CodingPlanReadiness[] = [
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

function collectText(node: { props?: { children?: unknown }; children?: unknown }): string {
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

function allTexts(root: ReturnType<typeof createRoot>): string[] {
  return root.container.queryAll((node) => node.type === "Text").map((node) => collectText(node));
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function mockController() {
  return {
    present: vi.fn<SheetController<void>["present"]>().mockResolvedValue({ status: "cancelled" }),
    confirm: vi.fn<SheetController<void>["confirm"]>(),
    cancel: vi.fn<SheetController<void>["cancel"]>(),
  } satisfies SheetController<void>;
}

beforeEach(() => {
  clipboardRead.mockReset();
  openUrl.mockReset();
  postRequests.length = 0;
  const defaultCredential: ModelCredentialSummary = {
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
  nextConnectResult = {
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
  nextReplaceResult = {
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
  nextRecheckResult = {
    ok: true,
    response: {
      ok: true,
      credential: { ...defaultCredential, checkedAt: 2 },
    },
  };
  nextDisconnectResult = {
    ok: true,
    response: {
      deleted: true,
      credentialId: "cred_anth_1",
      updatedBotIds: ["bot_iris", "bot_atlas"],
    },
  };
  nextBalanceResult = {
    credentialId: "cred_anth_1",
    provider: "openrouter",
    status: "available",
    currency: "USD",
    amount: 12.4,
    formatted: "$12.40 left",
  };
  nextCustomDiscoverResult = {
    ok: true,
    response: {
      normalizedBaseUrl: "https://llm.internal.example.com/v1",
      models: ["qwen2.5-coder:32b", "llama3.3:70b", "deepseek-r1:32b"],
    },
  };
  nextCustomConnectResult = {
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

    nextConnectResult = {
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
    nextConnectResult = {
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

    const connectCall = postRequests.filter((r) => r.path === "/api/models/credentials/connect")[1];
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

    expect(postRequests.find((r) => r.path === "/api/models/slots/update")?.body).toMatchObject({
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
      nextConnectResult = {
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

    // 2. Check again calls /api/models/credentials/recheck and reports failures inline.
    nextRecheckResult = {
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

    expect(postRequests.find((r) => r.path === "/api/models/credentials/recheck")?.body).toEqual({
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

    nextReplaceResult = {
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

    // 4. Replace key -> success calls /api/models/credentials/replace and returns to manage with new last4.
    nextReplaceResult = {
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

    const replaceCalls = postRequests.filter((r) => r.path === "/api/models/credentials/replace");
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

    expect(postRequests.find((r) => r.path === "/api/models/credentials/disconnect")?.body).toEqual(
      {
        credentialId: "cred_anth_1",
        replacement: {
          mode: "subscription_cli",
          provider: "codex-app-server",
          modelId: "gpt-5-codex",
          cliKind: "codex",
        },
      },
    );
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

    expect(postRequests.find((r) => r.path === "/api/models/custom/models")?.body).toEqual({
      baseUrl: "https://llm.internal.example.com/v1",
      protocol: "openai-completions",
    });
    const discoveredTexts = allTexts(root);
    expect(discoveredTexts).toContain("qwen2.5-coder:32b");
    expect(discoveredTexts).toContain("llama3.3:70b");

    // Pick second model and submit -> calls /api/models/credentials/connect-custom and shows done step.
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

    expect(
      postRequests.find((r) => r.path === "/api/models/credentials/connect-custom")?.body,
    ).toEqual({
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
    nextReplaceResult = {
      ok: true,
      response: { credential: { ...customCred, keyLast4: "4321" } },
    };
    nextDisconnectResult = {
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

    expect(postRequests.find((r) => r.path === "/api/models/credentials/replace")?.body).toEqual({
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
      postRequests.find((r) => r.path === "/api/models/credentials/disconnect")?.body,
    ).toMatchObject({
      credentialId: "cred_custom_1",
    });
  });
});
