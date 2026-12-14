import { ModelAccessRequestError } from "@sigo/model-access/client";
import type {
  CodingPlanReadiness,
  ConnectCustomEndpointRequest,
  ConnectCustomEndpointResponse,
  ConnectModelCredentialRequest,
  ConnectModelCredentialResponse,
  DiscoverCustomModelsRequest,
  DiscoverCustomModelsResponse,
  ModelReadiness,
} from "@sigo/model-access/contract";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { AddProviderDialog } from "./add-provider-dialog.tsx";

const connectMutate = vi.fn();
const discoverCustomMutate = vi.fn();
const connectCustomMutate = vi.fn();
const replaceMutate = vi.fn();
const recheckMutate = vi.fn();
const disconnectMutate = vi.fn();
const updateSlotsMutate = vi.fn();
const signInStart = vi.fn();

vi.mock("../model-access-api.ts", () => ({
  ModelAccessRequestError,
  useCredentialBalance: () => ({ data: undefined, isPending: false }),
  useModelAccessMutations: () => ({
    connectCredential: { mutate: connectMutate, isPending: false },
    discoverCustomModels: { mutate: discoverCustomMutate, isPending: false },
    connectCustomEndpoint: { mutate: connectCustomMutate, isPending: false },
    replaceCredential: { mutate: replaceMutate, isPending: false },
    recheckCredential: { mutate: recheckMutate, isPending: false },
    disconnectCredential: { mutate: disconnectMutate, isPending: false },
    updateSlots: { mutate: updateSlotsMutate, isPending: false },
    detectClis: { mutate: vi.fn(), isPending: false },
    clearQuota: { mutate: vi.fn(), isPending: false },
    signIn: { mutate: vi.fn(), isPending: false },
  }),
}));

vi.mock("../use-coding-plan-sign-in.ts", () => ({
  useCodingPlanSignIn: () => ({ start: signInStart, pending: false }),
}));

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

beforeEach(() => {
  connectMutate.mockReset();
  discoverCustomMutate.mockReset();
  connectCustomMutate.mockReset();
  replaceMutate.mockReset();
  recheckMutate.mockReset();
  disconnectMutate.mockReset();
  updateSlotsMutate.mockReset();
  signInStart.mockReset();
});

describe("AddProviderDialog (DeskAddProvider, SIGO-803)", () => {
  test("walks through list -> wrong provider switch -> failed invalid_key -> valid key -> connected", () => {
    const onOpenChange = vi.fn();
    render(
      <AddProviderDialog
        open
        onOpenChange={onOpenChange}
        environmentId="env_local"
        computerName="leendeMacBook-Pro"
        botId="bot_iris"
        botName="Iris"
        codingPlans={CODING_PLANS}
        credentials={[]}
      />,
    );

    // 1. Grouped provider list is shown.
    expect(screen.getByRole("heading", { name: "Add provider" })).toBeTruthy();
    expect(screen.getByText("Coding plans · use a subscription you already pay for")).toBeTruthy();
    expect(screen.getByText("API keys · your provider bills you per token")).toBeTruthy();
    expect(screen.getByText("Self-hosted")).toBeTruthy();

    // 2. Select Anthropic -> one-field key form with disabled submit.
    fireEvent.click(screen.getByRole("button", { name: /^Anthropic Claude models/i }));
    expect(screen.getByRole("heading", { name: "Connect Anthropic" })).toBeTruthy();
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Verify and connect" });
    expect(submit.disabled).toBe(true);

    // 3. Paste an OpenRouter key -> wrong-provider hint appears, submit stays disabled.
    const input = screen.getByLabelText("API key");
    fireEvent.change(input, { target: { value: "sk-or-v1-test-openrouter-91d0" } });
    expect(screen.getByText(/This looks like an/i)).toBeTruthy();
    expect(submit.disabled).toBe(true);

    // 4. Switch to OpenRouter -> keeps key and enables submit; back & re-select Anthropic.
    fireEvent.click(screen.getByRole("button", { name: "Connect OpenRouter" }));
    expect(screen.getByRole("heading", { name: "Connect OpenRouter" })).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Verify and connect" }).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Back to providers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Anthropic Claude models/i }));

    // 5. Submit an invalid Anthropic key -> verifying state -> single-line danger error.
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "sk-ant-api03-bad-key-0000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify and connect" }));
    expect(
      screen.getByText(/leendeMacBook-Pro is sending a one-token test to api\.anthropic\.com/i),
    ).toBeTruthy();

    const [, firstHandlers] = connectMutate.mock.calls[0] as [
      ConnectModelCredentialRequest,
      { onError: (error: unknown) => void },
    ];
    act(() => {
      firstHandlers.onError(
        new ModelAccessRequestError(
          "invalid_key",
          "The provider did not accept this API key.",
          422,
        ),
      );
    });
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("Anthropic didn't accept this key.")).toBeTruthy();
    expect(within(alert).getByRole("link", { name: "Open console" })).toBeTruthy();
    expect(screen.getByLabelText("API key").getAttribute("aria-invalid")).toBe("true");

    // 6. Replace with valid key and submit -> connected confirmation with Bot name & model picker.
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "sk-ant-api03-valid-key-4f2a" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify and connect" }));

    const [secondReq, secondHandlers] = connectMutate.mock.calls[1] as [
      ConnectModelCredentialRequest,
      { onSuccess: (response: ConnectModelCredentialResponse) => void },
    ];
    expect(secondReq).toEqual({
      provider: "anthropic",
      apiKey: "sk-ant-api03-valid-key-4f2a",
      modelId: "claude-sonnet-4-6",
      botId: "bot_iris",
    });

    act(() => {
      secondHandlers.onSuccess({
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
      });
    });

    expect(screen.getByRole("heading", { name: "Anthropic connected" })).toBeTruthy();
    expect(
      screen.getByText(
        "The key works on leendeMacBook-Pro. Iris now thinks with Claude Sonnet 4.6.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Model for Iris")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("custom endpoint step discovers models, falls back to manual ID on error, surfaces tool_unsupported, and connects (SIGO-806)", () => {
    const onOpenChange = vi.fn();
    render(
      <AddProviderDialog
        open
        onOpenChange={onOpenChange}
        environmentId="env_local"
        computerName="leendeMacBook-Pro"
        botId="bot_iris"
        botName="Iris"
        codingPlans={CODING_PLANS}
        credentials={[]}
      />,
    );

    // 1. Select Custom endpoint from list.
    fireEvent.click(screen.getByRole("button", { name: /^Custom endpoint/i }));
    expect(screen.getByRole("heading", { name: "Custom endpoint" })).toBeTruthy();

    // 2. Fill Base URL, switch API format to Anthropic API, trigger model discovery via blur.
    const urlInput = screen.getByLabelText("Base URL");
    fireEvent.change(urlInput, { target: { value: "https://llm.internal.example.com/v1" } });
    fireEvent.click(screen.getByRole("radio", { name: "Anthropic API" }));
    fireEvent.blur(urlInput);

    expect(discoverCustomMutate).toHaveBeenCalled();
    const [discoverReq, discoverHandlers] = discoverCustomMutate.mock.calls.at(-1) as [
      DiscoverCustomModelsRequest,
      {
        onSuccess: (response: DiscoverCustomModelsResponse) => void;
        onError: (error: unknown) => void;
      },
    ];
    expect(discoverReq).toMatchObject({
      baseUrl: "https://llm.internal.example.com/v1",
      protocol: "anthropic-messages",
    });

    // 3. Discovery returns 3 models -> listbox renders and allows choosing a model.
    act(() => {
      discoverHandlers.onSuccess({
        normalizedBaseUrl: "https://llm.internal.example.com/v1",
        models: ["qwen2.5-coder:32b", "llama3.3:70b", "deepseek-r1:32b"],
      });
    });
    expect(screen.getByText("· 3 found")).toBeTruthy();
    const listbox = screen.getByRole("listbox", { name: "Model" });
    expect(within(listbox).getByRole("option", { name: "qwen2.5-coder:32b" })).toBeTruthy();
    fireEvent.click(within(listbox).getByRole("option", { name: "llama3.3:70b" }));

    // 4. Submit with tool-unsupported failure -> inline alert shown.
    fireEvent.click(screen.getByRole("button", { name: "Verify and connect" }));
    const [firstConnectReq, firstConnectHandlers] = connectCustomMutate.mock.calls[0] as [
      ConnectCustomEndpointRequest,
      {
        onSuccess: (response: ConnectCustomEndpointResponse) => void;
        onError: (error: unknown) => void;
      },
    ];
    expect(firstConnectReq).toEqual({
      baseUrl: "https://llm.internal.example.com/v1",
      protocol: "anthropic-messages",
      modelId: "llama3.3:70b",
      botId: "bot_iris",
    });

    act(() => {
      firstConnectHandlers.onError(
        new ModelAccessRequestError(
          "tool_unsupported",
          "The model answered without calling tools.",
          422,
        ),
      );
    });
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("llama3.3:70b answered without calling tools.")).toBeTruthy();

    // 5. Discovery error switches to manual model ID input fallback, then connects cleanly.
    fireEvent.blur(urlInput);
    const [, secondDiscoverHandlers] = discoverCustomMutate.mock.calls.at(-1) as [
      DiscoverCustomModelsRequest,
      { onError: (error: unknown) => void },
    ];
    act(() => {
      secondDiscoverHandlers.onError(
        new ModelAccessRequestError("network_error", "Could not reach endpoint.", 422),
      );
    });
    expect(screen.getByText("· enter manually")).toBeTruthy();
    const manualInput = screen.getByLabelText("Model ID");
    fireEvent.change(manualInput, { target: { value: "qwen2.5-coder:32b" } });

    fireEvent.click(screen.getByRole("button", { name: "Verify and connect" }));
    const [secondConnectReq, secondConnectHandlers] = connectCustomMutate.mock.calls[1] as [
      ConnectCustomEndpointRequest,
      { onSuccess: (response: ConnectCustomEndpointResponse) => void },
    ];
    expect(secondConnectReq).toEqual({
      baseUrl: "https://llm.internal.example.com/v1",
      protocol: "anthropic-messages",
      modelId: "qwen2.5-coder:32b",
      botId: "bot_iris",
    });

    act(() => {
      secondConnectHandlers.onSuccess({
        credential: {
          id: "cred_custom_1",
          environmentId: "env_local",
          provider: "custom",
          mode: "custom_https",
          baseUrl: "https://llm.internal.example.com/v1",
          keyLast4: "",
          status: "ok",
          checkedAt: 1,
          protocol: "anthropic-messages",
          createdAt: 1,
          updatedAt: 1,
        },
        slots: {
          botId: "bot_iris",
          brain: {
            mode: "custom_https",
            provider: "custom",
            modelId: "qwen2.5-coder:32b",
            credentialId: "cred_custom_1",
          },
          routineCheap: {
            mode: "custom_https",
            provider: "custom",
            modelId: "qwen2.5-coder:32b",
            credentialId: "cred_custom_1",
          },
          updatedAt: 1,
        },
        readiness: { state: "ready", credentialId: "cred_custom_1", fix: null, checkedAt: 1 },
      });
    });

    expect(
      screen.getByRole("heading", { name: "llm.internal.example.com connected" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("manages, replaces key on, and disconnects a connected custom endpoint", () => {
    const customCred = {
      id: "cred_custom_1",
      environmentId: "env_local",
      provider: "custom" as const,
      mode: "custom_https" as const,
      baseUrl: "https://llm.internal.example.com/v1",
      keyLast4: "",
      status: "ok" as const,
      checkedAt: 1_750_000_000_000,
      protocol: "anthropic-messages" as const,
      createdAt: 1_750_000_000_000,
      updatedAt: 1_750_000_000_000,
    };
    const onOpenChange = vi.fn();
    render(
      <AddProviderDialog
        open
        onOpenChange={onOpenChange}
        environmentId="env_local"
        computerName="leendeMacBook-Pro"
        codingPlans={CODING_PLANS}
        credentials={[customCred]}
        bots={[{ id: "bot_iris", name: "Iris" }]}
        botModels={[
          {
            botId: "bot_iris",
            brain: {
              mode: "custom_https",
              provider: "custom",
              modelId: "qwen2.5-coder:32b",
              credentialId: customCred.id,
            },
            routineCheap: {
              mode: "custom_https",
              provider: "custom",
              modelId: "qwen2.5-coder:32b",
              credentialId: customCred.id,
            },
            updatedAt: 1,
          },
        ]}
        initialStep="manage"
        initialProviderId="custom"
        initialCredentialId={customCred.id}
      />,
    );

    expect(screen.getByRole("heading", { name: "llm.internal.example.com" })).toBeTruthy();
    expect(screen.getByText("https://llm.internal.example.com/v1")).toBeTruthy();
    expect(screen.getByText("Anthropic API")).toBeTruthy();
    expect(screen.getByText("Optional / None")).toBeTruthy();

    // Replace key flow on custom endpoint.
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(
      screen.getByRole("heading", { name: "Replace llm.internal.example.com key" }),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("New API key"), {
      target: { value: "sk-custom-rotated-9999" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify and replace" }));
    expect(replaceMutate).toHaveBeenCalledTimes(1);
    const [replaceReq, replaceHandlers] = replaceMutate.mock.calls[0] as [
      { credentialId: string; apiKey: string },
      { onSuccess: (res: unknown) => void },
    ];
    expect(replaceReq).toEqual({
      credentialId: "cred_custom_1",
      apiKey: "sk-custom-rotated-9999",
    });
    act(() => {
      replaceHandlers.onSuccess({ credential: { ...customCred, keyLast4: "9999" } });
    });
    expect(screen.getByRole("heading", { name: "llm.internal.example.com" })).toBeTruthy();

    // Disconnect flow on custom endpoint.
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(
      screen.getByRole("heading", { name: "Disconnect llm.internal.example.com?" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect llm.internal.example.com" }));
    expect(disconnectMutate).toHaveBeenCalledTimes(1);
    const [disconnectReq, disconnectHandlers] = disconnectMutate.mock.calls[0] as [
      { credentialId: string; replacement?: unknown },
      { onSuccess: () => void },
    ];
    expect(disconnectReq.credentialId).toBe("cred_custom_1");
    expect(disconnectReq.replacement).toMatchObject({ mode: "subscription_cli" });
    act(() => {
      disconnectHandlers.onSuccess();
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
