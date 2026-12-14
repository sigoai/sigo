import { describe, expect, it } from "vitest";

import { ModelAccessRequestError } from "../client.ts";
import type { CodingPlanReadiness, ModelCredentialSummary } from "../contract.ts";
import {
  addProviderFlowCopy,
  addProviderStepTitle,
  buildAddProviderListGroups,
  customEndpointModelCountLabel,
  getCustomEndpointErrorPresentation,
  getProviderProbeErrorPresentation,
} from "./add-provider-copy.ts";
import {
  addProviderFlowReducer,
  canSubmitAddProviderKey,
  canSubmitCustomEndpoint,
  createInitialAddProviderState,
  effectiveCustomModelId,
  extractCustomEndpointError,
  extractProviderProbeErrorCode,
} from "./add-provider-flow.ts";

const CONNECTED_ANTHROPIC: ModelCredentialSummary = {
  id: "cred_anth_1",
  environmentId: "env_local",
  label: "Anthropic",
  provider: "anthropic",
  mode: "byok_api",
  modelId: "claude-sonnet-4-6",
  keyHint: "sk-a...4f2a",
  keyLast4: "4f2a",
  status: "ok",
  checkedAt: 1_750_000_000_000,
  protocol: "anthropic-messages",
  verifiedAt: 1_750_000_000_000,
  createdAt: 1_750_000_000_000,
  updatedAt: 1_750_000_000_000,
};

describe("Add provider headless flow state machine (SIGO-803)", () => {
  it("transitions list -> connect -> verifying -> failed -> connect -> done and clears secret key on success", () => {
    let state = createInitialAddProviderState();
    expect(state.step).toBe("list");
    expect(canSubmitAddProviderKey(state)).toBe(false);

    // Select Anthropic from the provider list.
    state = addProviderFlowReducer(state, { type: "select_provider", providerId: "anthropic" });
    expect(state.step).toBe("connect");
    expect(state.providerId).toBe("anthropic");
    expect(state.selectedModelId).toBe("claude-sonnet-4-6");
    expect(canSubmitAddProviderKey(state)).toBe(false);

    // Whitespace-only input keeps submit disabled.
    state = addProviderFlowReducer(state, { type: "set_api_key", apiKey: "   " });
    expect(canSubmitAddProviderKey(state)).toBe(false);

    // Pasting a matching key enables submit.
    state = addProviderFlowReducer(state, {
      type: "set_api_key",
      apiKey: "sk-ant-api03-test-key-4f2a",
    });
    expect(state.detectedOtherProvider).toBeNull();
    expect(canSubmitAddProviderKey(state)).toBe(true);

    // Start verification.
    state = addProviderFlowReducer(state, { type: "submit_start" });
    expect(state.step).toBe("verifying");
    expect(canSubmitAddProviderKey(state)).toBe(false);
    // Back is ignored while verifying.
    expect(addProviderFlowReducer(state, { type: "back" }).step).toBe("verifying");

    // Verification fails.
    state = addProviderFlowReducer(state, {
      type: "submit_failure",
      errorCode: "invalid_key",
    });
    expect(state.step).toBe("failed");
    expect(state.errorCode).toBe("invalid_key");
    // Retry / resubmit is allowed on failure while key is present.
    expect(canSubmitAddProviderKey(state)).toBe(true);

    // Editing the key clears failure and returns to connect.
    state = addProviderFlowReducer(state, {
      type: "set_api_key",
      apiKey: "sk-ant-api03-fixed-key-4f2a",
    });
    expect(state.step).toBe("connect");
    expect(state.errorCode).toBeNull();

    // Verify succeeds -> done, secret key cleared from UI state.
    state = addProviderFlowReducer(state, { type: "submit_start" });
    state = addProviderFlowReducer(state, {
      type: "submit_success",
      credential: CONNECTED_ANTHROPIC,
      modelId: "claude-sonnet-4-6",
    });
    expect(state.step).toBe("done");
    expect(state.apiKey).toBe("");
    expect(state.connectedCredential).toEqual(CONNECTED_ANTHROPIC);
    expect(state.credentialId).toBe("cred_anth_1");
  });

  it("detects another provider's key prefix, disables submit while mismatched, and switches preserving the pasted key", () => {
    let state = createInitialAddProviderState();
    state = addProviderFlowReducer(state, { type: "select_provider", providerId: "anthropic" });

    // Paste an OpenRouter key while connecting Anthropic.
    state = addProviderFlowReducer(state, {
      type: "set_api_key",
      apiKey: "sk-or-v1-8f2c000000000091d0",
    });
    expect(state.detectedOtherProvider).toBe("openrouter");
    expect(canSubmitAddProviderKey(state)).toBe(false);

    // Switch to OpenRouter: keeps key, updates recommended model, enables submit.
    state = addProviderFlowReducer(state, { type: "switch_to_detected_provider" });
    expect(state.providerId).toBe("openrouter");
    expect(state.apiKey).toBe("sk-or-v1-8f2c000000000091d0");
    expect(state.detectedOtherProvider).toBeNull();
    expect(state.selectedModelId).toBe("anthropic/claude-sonnet-4-6");
    expect(canSubmitAddProviderKey(state)).toBe(true);

    // Clear key resets input and disables submit.
    state = addProviderFlowReducer(state, { type: "clear_api_key" });
    expect(state.apiKey).toBe("");
    expect(canSubmitAddProviderKey(state)).toBe(false);
  });

  it("supports picking another model to recover from model_unavailable", () => {
    let state = createInitialAddProviderState();
    state = addProviderFlowReducer(state, { type: "select_provider", providerId: "anthropic" });
    state = addProviderFlowReducer(state, { type: "set_api_key", apiKey: "sk-ant-tier1-1234" });
    state = addProviderFlowReducer(state, { type: "submit_start" });
    state = addProviderFlowReducer(state, {
      type: "submit_failure",
      errorCode: "model_unavailable",
    });

    state = addProviderFlowReducer(state, { type: "open_model_picker" });
    expect(state.pickingFallbackModel).toBe(true);

    state = addProviderFlowReducer(state, { type: "select_model", modelId: "claude-haiku-4-5" });
    expect(state.pickingFallbackModel).toBe(false);
    expect(state.selectedModelId).toBe("claude-haiku-4-5");
    expect(state.step).toBe("connect");
    expect(state.errorCode).toBeNull();
  });

  it("extracts normalized probe error codes from ModelAccessRequestError and falls back to network_error", () => {
    expect(
      extractProviderProbeErrorCode(new ModelAccessRequestError("out_of_credit", "No credit", 422)),
    ).toBe("out_of_credit");
    expect(
      extractProviderProbeErrorCode(
        new ModelAccessRequestError("unknown", "msg", 422, {
          kind: "tool_probe_failed",
          code: "tool_unsupported",
          message: "No tools",
          retryable: false,
        }),
      ),
    ).toBe("tool_unsupported");
    expect(extractProviderProbeErrorCode(new Error("Failed to fetch"))).toBe("network_error");
  });
});

describe("Add provider headless copy & list groups (SIGO-803)", () => {
  it("maps all 6 error codes to DeskAddProvider copy, tones, and actions", () => {
    const common = {
      providerId: "anthropic" as const,
      modelDisplayName: "Claude Sonnet 4.6",
      computerName: "leendeMacBook-Pro",
    };

    const invalidKey = getProviderProbeErrorPresentation({ ...common, errorCode: "invalid_key" });
    expect(invalidKey).toMatchObject({
      tone: "danger",
      outlineInput: true,
      title: "Anthropic didn't accept this key",
      body: "Check that you copied all of it, or create a new one.",
      action: {
        kind: "open_url",
        label: "Open console",
        url: "https://console.anthropic.com/settings/keys",
      },
    });

    const outOfCredit = getProviderProbeErrorPresentation({
      ...common,
      errorCode: "out_of_credit",
    });
    expect(outOfCredit).toMatchObject({
      tone: "attention",
      outlineInput: false,
      title: "This key has no credit left",
      action: {
        kind: "open_url",
        label: "Add credit",
        url: "https://console.anthropic.com/settings/billing",
      },
    });

    const rateLimited = getProviderProbeErrorPresentation({
      ...common,
      errorCode: "rate_limited",
    });
    expect(rateLimited).toMatchObject({
      tone: "attention",
      outlineInput: false,
      title: "Anthropic is busy with this key",
      action: { kind: "retry", label: "Try again" },
    });

    const modelUnavailable = getProviderProbeErrorPresentation({
      ...common,
      errorCode: "model_unavailable",
    });
    expect(modelUnavailable).toMatchObject({
      tone: "attention",
      outlineInput: false,
      title: "This key can't use Claude Sonnet 4.6",
      action: { kind: "pick_model", label: "Pick a model" },
    });

    const toolUnsupported = getProviderProbeErrorPresentation({
      ...common,
      errorCode: "tool_unsupported",
    });
    expect(toolUnsupported).toMatchObject({
      tone: "attention",
      outlineInput: false,
      title: "Claude Sonnet 4.6 answered without calling tools",
      action: null,
    });

    const network = getProviderProbeErrorPresentation({ ...common, errorCode: "network_error" });
    expect(network).toMatchObject({
      tone: "attention",
      outlineInput: false,
      title: "Couldn't reach api.anthropic.com",
      body: "leendeMacBook-Pro had no answer within 30 seconds. Check its network, VPN or proxy, then try again.",
      action: { kind: "retry", label: "Try again" },
    });
  });

  it("builds grouped provider list with coding plans, all 6 API key providers, and custom endpoint", () => {
    const codingPlans: CodingPlanReadiness[] = [
      {
        codingPlan: "claude-code",
        displayName: "Claude Code",
        readiness: {
          state: "sign_in_required",
          codingPlan: "claude-code",
          fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
          checkedAt: 1,
        },
      },
      {
        codingPlan: "codex",
        displayName: "Codex",
        readiness: { state: "ready", codingPlan: "codex", fix: null, checkedAt: 1 },
      },
      {
        codingPlan: "antigravity",
        displayName: "Antigravity",
        readiness: {
          state: "not_found",
          codingPlan: "antigravity",
          fix: {
            kind: "install",
            codingPlan: "antigravity",
            guideUrl: "https://antigravity.google/download",
          },
          checkedAt: 1,
        },
      },
    ];

    const groups = buildAddProviderListGroups({
      codingPlans,
      credentials: [CONNECTED_ANTHROPIC],
    });
    expect(groups).toHaveLength(3);
    expect(groups[0]?.rows.map((r) => [r.id, r.status?.label ?? null])).toEqual([
      ["claude-code", "Sign in required"],
      ["codex", "Ready"],
      ["antigravity", null],
    ]);
    expect(groups[1]?.rows.map((r) => [r.id, r.status?.label ?? null])).toEqual([
      ["anthropic", "Connected"],
      ["openai", null],
      ["google", null],
      ["openrouter", null],
      ["deepseek", null],
      ["kimi", null],
    ]);
    expect(groups[2]?.rows.map((r) => r.id)).toEqual(["custom"]);

    const copy = addProviderFlowCopy({
      providerId: "anthropic",
      computerName: "leendeMacBook-Pro",
      botName: "Iris",
      modelDisplayName: "Claude Sonnet 4.6",
    });
    expect(copy.connectedSummary).toBe(
      "The key works on leendeMacBook-Pro. Iris now thinks with Claude Sonnet 4.6.",
    );
    expect(copy.verifyingStatus).toBe(
      "leendeMacBook-Pro is sending a one-token test to api.anthropic.com…",
    );
  });
});

describe("Add provider custom endpoint headless flow & copy (SIGO-806)", () => {
  it("transitions list -> connect-custom -> discovery -> tool_unsupported -> done and supports manual fallback", () => {
    let state = createInitialAddProviderState();
    state = addProviderFlowReducer(state, { type: "select_custom" });
    expect(state.step).toBe("connect-custom");
    expect(state.customProtocol).toBe("openai-completions");
    expect(canSubmitCustomEndpoint(state)).toBe(false);

    // Fill Base URL and switch to Anthropic API.
    state = addProviderFlowReducer(state, {
      type: "set_custom_base_url",
      baseUrl: "https://llm.internal.example.com/v1",
    });
    state = addProviderFlowReducer(state, {
      type: "set_custom_protocol",
      protocol: "anthropic-messages",
    });
    expect(state.customProtocol).toBe("anthropic-messages");
    expect(canSubmitCustomEndpoint(state)).toBe(false);

    // Discovery succeeds -> auto-selects first model and enables submit (even without API key!).
    state = addProviderFlowReducer(state, { type: "custom_discovery_start" });
    expect(state.customDiscoveryStatus).toBe("loading");
    state = addProviderFlowReducer(state, {
      type: "custom_discovery_success",
      models: ["qwen2.5-coder:32b", "llama3.3:70b"],
    });
    expect(state.customDiscoveryStatus).toBe("loaded");
    expect(effectiveCustomModelId(state)).toBe("qwen2.5-coder:32b");
    expect(canSubmitCustomEndpoint(state)).toBe(true);

    // Pick second discovered model.
    state = addProviderFlowReducer(state, { type: "select_model", modelId: "llama3.3:70b" });
    expect(effectiveCustomModelId(state)).toBe("llama3.3:70b");

    // Submit starts -> blocks back/submit; tool_unsupported returns to connect-custom with error.
    state = addProviderFlowReducer(state, { type: "custom_submit_start" });
    expect(state.customVerifying).toBe(true);
    expect(canSubmitCustomEndpoint(state)).toBe(false);
    expect(addProviderFlowReducer(state, { type: "back" }).step).toBe("connect-custom");

    state = addProviderFlowReducer(state, {
      type: "custom_submit_failure",
      errorCode: "tool_unsupported",
      message: "The model answered without calling tools.",
    });
    expect(state.customVerifying).toBe(false);
    expect(state.step).toBe("connect-custom");
    expect(state.customErrorCode).toBe("tool_unsupported");

    // Discovery failure falls back cleanly to manual model ID input.
    state = addProviderFlowReducer(state, {
      type: "custom_discovery_failure",
      message: "Could not load models.",
    });
    expect(state.customDiscoveryStatus).toBe("error");
    expect(state.customDiscoveredModels).toEqual([]);
    expect(canSubmitCustomEndpoint(state)).toBe(false);

    state = addProviderFlowReducer(state, {
      type: "set_custom_manual_model_id",
      modelId: "manual-tool-model",
    });
    expect(effectiveCustomModelId(state)).toBe("manual-tool-model");
    expect(canSubmitCustomEndpoint(state)).toBe(true);

    // Submit succeeds -> done, clears secret custom API key.
    state = addProviderFlowReducer(state, {
      type: "set_custom_api_key",
      apiKey: "sk-custom-secret-9999",
    });
    state = addProviderFlowReducer(state, { type: "custom_submit_start" });
    state = addProviderFlowReducer(state, {
      type: "submit_success",
      credential: {
        ...CONNECTED_ANTHROPIC,
        id: "cred_custom_1",
        provider: "custom",
        mode: "custom_https",
        label: "llm.internal.example.com",
        baseUrl: "https://llm.internal.example.com/v1",
        modelId: "manual-tool-model",
        protocol: "anthropic-messages",
      },
      modelId: "manual-tool-model",
    });
    expect(state.step).toBe("done");
    expect(state.customApiKey).toBe("");
    expect(state.customVerifying).toBe(false);
    expect(addProviderStepTitle("done", null, "connect", "llm.internal.example.com")).toBe(
      "llm.internal.example.com connected",
    );
  });

  it("formats custom endpoint model counts and error presentations cleanly", () => {
    expect(customEndpointModelCountLabel("loaded", 3)).toBe("· 3 found");
    expect(customEndpointModelCountLabel("loading", 0)).toBe("· loading…");
    expect(customEndpointModelCountLabel("error", 0)).toBe("· enter manually");

    const toolErr = getCustomEndpointErrorPresentation({
      errorCode: "tool_unsupported",
      modelId: "llama3.3:70b",
      baseUrl: "https://llm.internal.example.com/v1",
      computerName: "leendeMacBook-Pro",
    });
    expect(toolErr).toMatchObject({
      tone: "attention",
      title: "llama3.3:70b answered without calling tools",
    });

    const httpsErr = getCustomEndpointErrorPresentation({
      errorCode: "https_required",
      message: "Custom endpoints must use HTTPS; plain HTTP URLs are rejected.",
      modelId: "llama3.3:70b",
      baseUrl: "http://llm.internal.example.com/v1",
      computerName: "leendeMacBook-Pro",
    });
    expect(httpsErr).toMatchObject({
      tone: "danger",
      outlineBaseUrl: true,
      title: "Custom endpoints must use HTTPS",
    });

    expect(
      extractCustomEndpointError(
        new ModelAccessRequestError("https_required", "Custom endpoints must use HTTPS.", 400),
      ),
    ).toEqual({ code: "https_required", message: "Custom endpoints must use HTTPS." });
  });
});
