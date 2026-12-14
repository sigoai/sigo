import { describe, expect, it } from "vitest";

import { ModelAccessRequestError } from "../client.ts";
import type { CodingPlanReadiness, ModelCredentialSummary } from "../contract.ts";
import {
  MODELS_PAGE_QUICK_PICKS,
  addProviderFlowCopy,
  addProviderStepTitle,
  buildAddProviderListGroups,
  buildDisconnectCopy,
  buildManageCredentialFacts,
  buildReplacementModelOptions,
  customEndpointModelCountLabel,
  describeBotModelCredentialStatus,
  formatBotNameListAnd,
  formatCredentialStatusLine,
  formatRelativeCheckTime,
  getCustomEndpointErrorPresentation,
  getProviderProbeErrorPresentation,
} from "./add-provider-copy.ts";
import {
  addProviderFlowReducer,
  canSubmitAddProviderKey,
  canSubmitCustomEndpoint,
  canSubmitDisconnect,
  createInitialAddProviderState,
  effectiveCustomModelId,
  extractCustomEndpointError,
  extractProviderProbeErrorCode,
} from "./add-provider-flow.ts";

const CONNECTED_ANTHROPIC: ModelCredentialSummary = {
  id: "cred_anth_1",
  environmentId: "env_local",
  provider: "anthropic",
  mode: "byok_api",
  keyLast4: "4f2a",
  status: "ok",
  checkedAt: 1_750_000_000_000,
  protocol: "anthropic-messages",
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

describe("Add provider manage, replace, and disconnect headless flow (SIGO-805)", () => {
  it("transitions manage -> replace -> verifying -> failed -> manage and manage -> replace -> verifying -> manage on success", () => {
    let state = createInitialAddProviderState();
    state = addProviderFlowReducer(state, {
      type: "select_provider",
      providerId: "anthropic",
      existingCredentialId: CONNECTED_ANTHROPIC.id,
    });
    expect(state.step).toBe("manage");
    expect(state.providerId).toBe("anthropic");
    expect(state.credentialId).toBe(CONNECTED_ANTHROPIC.id);

    // Open replace step.
    state = addProviderFlowReducer(state, {
      type: "open_replace",
      providerId: "anthropic",
      credentialId: CONNECTED_ANTHROPIC.id,
    });
    expect(state.step).toBe("replace");
    expect(state.mode).toBe("replace");
    expect(canSubmitAddProviderKey(state)).toBe(false);

    // Paste key and fail verification -> stays in replace mode so back goes to manage.
    state = addProviderFlowReducer(state, { type: "set_api_key", apiKey: "sk-ant-bad-0000" });
    expect(canSubmitAddProviderKey(state)).toBe(true);
    state = addProviderFlowReducer(state, { type: "submit_start" });
    expect(state.step).toBe("verifying");
    state = addProviderFlowReducer(state, { type: "submit_failure", errorCode: "invalid_key" });
    expect(state.step).toBe("failed");
    expect(state.mode).toBe("replace");

    // Back from failed replace returns to manage.
    const backToManage = addProviderFlowReducer(state, { type: "back" });
    expect(backToManage.step).toBe("manage");
    expect(backToManage.credentialId).toBe(CONNECTED_ANTHROPIC.id);

    // Succeeding a replace returns to manage with cleared key and updated credential.
    const updatedCred: ModelCredentialSummary = {
      ...CONNECTED_ANTHROPIC,
      keyLast4: "9e8b",
    };
    state = addProviderFlowReducer(state, { type: "set_api_key", apiKey: "sk-ant-good-9e8b" });
    expect(state.step).toBe("replace");
    state = addProviderFlowReducer(state, { type: "submit_start" });
    state = addProviderFlowReducer(state, { type: "submit_success", credential: updatedCred });
    expect(state.step).toBe("manage");
    expect(state.apiKey).toBe("");
    expect(state.mode).toBe("connect");
    expect(state.connectedCredential).toEqual(updatedCred);

    // Back from manage returns to list.
    expect(addProviderFlowReducer(state, { type: "back" }).step).toBe("list");
  });

  it("handles disconnect step replacement selection, validation, error, and back to manage", () => {
    let state = addProviderFlowReducer(createInitialAddProviderState(), {
      type: "open_manage",
      providerId: "anthropic",
      credentialId: CONNECTED_ANTHROPIC.id,
    });
    state = addProviderFlowReducer(state, {
      type: "open_disconnect",
      providerId: "anthropic",
      credentialId: CONNECTED_ANTHROPIC.id,
    });
    expect(state.step).toBe("disconnect");
    expect(canSubmitDisconnect(state, 0)).toBe(true);
    expect(canSubmitDisconnect(state, 2)).toBe(false);

    const replacement = {
      mode: "subscription_cli" as const,
      provider: "codex-app-server",
      modelId: "gpt-5-codex",
      cliKind: "codex" as const,
    };
    state = addProviderFlowReducer(state, { type: "set_replacement_target", target: replacement });
    expect(state.replacementTarget).toEqual(replacement);
    expect(canSubmitDisconnect(state, 2)).toBe(true);

    state = addProviderFlowReducer(state, {
      type: "disconnect_failure",
      message: "Choose a replacement model.",
    });
    expect(state.disconnectError).toBe("Choose a replacement model.");

    state = addProviderFlowReducer(state, { type: "back" });
    expect(state.step).toBe("manage");
    expect(state.disconnectError).toBeNull();
  });

  it("builds manage facts, status lines, disconnect copy, replacement options, and quick picks", () => {
    const now = 1_750_000_120_000; // 2 min after CONNECTED_ANTHROPIC.checkedAt
    expect(formatRelativeCheckTime(CONNECTED_ANTHROPIC.checkedAt, now)).toBe("2 min ago");
    expect(formatRelativeCheckTime(now - 10_000, now)).toBe("just now");
    expect(formatBotNameListAnd(["Iris"])).toBe("Iris");
    expect(formatBotNameListAnd(["Iris", "Atlas"])).toBe("Iris and Atlas");
    expect(formatBotNameListAnd(["Iris", "Atlas", "Nova"])).toBe("Iris, Atlas and Nova");

    expect(formatCredentialStatusLine(CONNECTED_ANTHROPIC, { now })).toEqual({
      label: "Working · ••••4f2a · checked 2 min ago",
      tone: "done",
    });
    expect(
      formatCredentialStatusLine(
        { ...CONNECTED_ANTHROPIC, status: "invalid_key", checkedAt: now - 5 * 60_000 },
        { now },
      ),
    ).toEqual({
      label: "Key rejected 5 min ago · ••••4f2a",
      tone: "danger",
    });
    expect(
      formatCredentialStatusLine(
        { ...CONNECTED_ANTHROPIC, provider: "openrouter", keyLast4: "91d0" },
        { balanceFormatted: "$12.40 left", now },
      ),
    ).toEqual({
      label: "Working · ••••91d0 · $12.40 left",
      tone: "done",
    });

    const anthropicFacts = buildManageCredentialFacts({
      credential: CONNECTED_ANTHROPIC,
      computerName: "leendeMacBook-Pro",
      usedByBotNames: ["Iris", "Atlas"],
      now,
    });
    expect(anthropicFacts).toEqual([
      { label: "Status", value: "Working · checked 2 min ago", dotTone: "done" },
      { label: "API key", value: "••••4f2a", mono: true },
      { label: "Saved on", value: "leendeMacBook-Pro · encrypted" },
      { label: "Sent only to", value: "api.anthropic.com" },
      { label: "Used by", value: "Iris, Atlas" },
      {
        label: "Spending",
        value: "Shown in Anthropic Console",
        linkLabel: "Check usage",
        linkUrl: "https://console.anthropic.com/settings/billing",
      },
    ]);

    const openRouterFacts = buildManageCredentialFacts({
      credential: { ...CONNECTED_ANTHROPIC, provider: "openrouter", keyLast4: "91d0" },
      computerName: "leendeMacBook-Pro",
      usedByBotNames: [],
      balance: {
        credentialId: "cred_or",
        provider: "openrouter",
        status: "available",
        amount: 12.4,
        currency: "USD",
        formatted: "$12.40 left",
      },
      now,
    });
    expect(openRouterFacts[4]).toEqual({ label: "Used by", value: "No Bots" });
    expect(openRouterFacts[5]).toEqual({
      label: "Balance",
      value: "$12.40 left",
      linkLabel: "Add credit",
      linkUrl: "https://openrouter.ai/settings/credits",
    });

    expect(
      buildDisconnectCopy({
        providerName: "Anthropic",
        computerName: "leendeMacBook-Pro",
        affectedBotNames: ["Iris", "Atlas"],
      }),
    ).toEqual({
      lead: "The key is deleted from leendeMacBook-Pro. Iris and Atlas use it; choose what they think with instead.",
      selectLabel: "Switch Iris and Atlas to",
      confirmLabel: "Disconnect Anthropic",
    });

    const options = buildReplacementModelOptions({
      codingPlans: [
        {
          codingPlan: "codex",
          displayName: "Codex",
          readiness: { state: "ready", codingPlan: "codex", fix: null, checkedAt: 1 },
        },
        {
          codingPlan: "claude-code",
          displayName: "Claude Code",
          readiness: {
            state: "not_found",
            codingPlan: "claude-code",
            fix: { kind: "install", codingPlan: "claude-code", guideUrl: "https://example.com" },
            checkedAt: 1,
          },
        },
      ],
      credentials: [
        CONNECTED_ANTHROPIC,
        { ...CONNECTED_ANTHROPIC, id: "cred_or", provider: "openrouter", keyLast4: "91d0" },
        { ...CONNECTED_ANTHROPIC, id: "cred_bad", provider: "openai", status: "invalid_key" },
      ],
      excludeCredentialId: CONNECTED_ANTHROPIC.id,
    });
    expect(options.map((item) => item.label)).toEqual([
      "Codex · coding plan",
      "OpenRouter · Claude Sonnet 4.6",
    ]);
    expect(MODELS_PAGE_QUICK_PICKS.map((pick) => pick.label)).toEqual([
      "Claude Code",
      "Codex",
      "Anthropic key",
      "OpenRouter key",
    ]);
  });

  it("supports managing, replacing, and disconnecting custom endpoints and formats their facts and status", () => {
    const customCred: ModelCredentialSummary = {
      id: "cred_custom_1",
      environmentId: "env_local",
      provider: "custom",
      mode: "custom_https",
      baseUrl: "https://llm.internal.example.com/v1",
      keyLast4: "",
      status: "ok",
      checkedAt: 1_750_000_000_000,
      protocol: "anthropic-messages",
      createdAt: 1_750_000_000_000,
      updatedAt: 1_750_000_000_000,
    };

    let state = addProviderFlowReducer(createInitialAddProviderState(), {
      type: "open_manage",
      providerId: "custom",
      credentialId: customCred.id,
    });
    expect(state.step).toBe("manage");
    expect(state.providerId).toBe("custom");
    expect(state.credentialId).toBe(customCred.id);
    expect(addProviderStepTitle("manage", "custom", "connect", "llm.internal.example.com")).toBe(
      "llm.internal.example.com",
    );

    state = addProviderFlowReducer(state, {
      type: "open_replace",
      providerId: "custom",
      credentialId: customCred.id,
    });
    expect(state.step).toBe("replace");
    expect(state.mode).toBe("replace");
    expect(addProviderStepTitle("replace", "custom", "replace", "llm.internal.example.com")).toBe(
      "Replace llm.internal.example.com key",
    );

    // Custom endpoints do not flag another provider's key prefix as mismatched.
    state = addProviderFlowReducer(state, {
      type: "set_api_key",
      apiKey: "sk-ant-custom-gw-1234",
    });
    expect(state.detectedOtherProvider).toBeNull();
    expect(canSubmitAddProviderKey(state)).toBe(true);

    state = addProviderFlowReducer(state, {
      type: "open_disconnect",
      providerId: "custom",
      credentialId: customCred.id,
    });
    expect(state.step).toBe("disconnect");
    expect(
      addProviderStepTitle("disconnect", "custom", "connect", "llm.internal.example.com"),
    ).toBe("Disconnect llm.internal.example.com?");

    const facts = buildManageCredentialFacts({
      credential: customCred,
      computerName: "leendeMacBook-Pro",
      usedByBotNames: ["Iris"],
      now: 1_750_000_120_000,
    });
    expect(facts).toEqual([
      { label: "Status", value: "Working · checked 2 min ago", dotTone: "done" },
      { label: "API key", value: "Optional / None", mono: true },
      { label: "Saved on", value: "leendeMacBook-Pro · encrypted" },
      { label: "Sent only to", value: "https://llm.internal.example.com/v1" },
      { label: "Protocol", value: "Anthropic API" },
      { label: "Used by", value: "Iris" },
    ]);

    expect(describeBotModelCredentialStatus(CONNECTED_ANTHROPIC)).toEqual({
      kind: "ok",
      tone: "done",
      text: "API key ••••4f2a · verified Jun 15",
    });
    expect(
      describeBotModelCredentialStatus({ ...CONNECTED_ANTHROPIC, status: "out_of_credit" }),
    ).toEqual({
      kind: "out_of_credit",
      tone: "attention",
      text: "Out of credit · ••••4f2a",
    });
    expect(
      describeBotModelCredentialStatus({ ...CONNECTED_ANTHROPIC, status: "invalid_key" }),
    ).toEqual({
      kind: "invalid_key",
      tone: "danger",
      text: "Key rejected · ••••4f2a",
    });
  });
});
