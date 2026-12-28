import type {
  CodingPlanChoices,
  CodingPlanReadiness,
  ModelAccessOverviewResponse,
  ModelCredentialSummary,
  ModelReadiness,
  ModelSlotConfig,
  ModelSlotTarget,
} from "@sigo/model-access/contract";
import { fireEvent, render as renderView, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { ModalStackProvider } from "../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../ui/modal-stack-store.ts";
import { BotModelRow } from "./bot-model-row.tsx";
import { BotModelDialog, BotModelPage } from "./bot-model-settings.tsx";
import { useBotModel } from "./use-bot-model.ts";

function render(ui: ReactElement) {
  const modalStackStore = createModalStackStore();
  return renderView(ui, {
    wrapper: ({ children }) => (
      <ModalStackProvider store={modalStackStore}>{children}</ModalStackProvider>
    ),
  });
}

const updateSlots = vi.fn();
const detect = vi.fn();
const signInMutate = vi.fn();
const openTerminal = vi.fn();
const overviewRefetch = vi.fn();
let overview: ModelAccessOverviewResponse | undefined;
let overviewError = false;

vi.mock("./model-access-api.ts", () => ({
  ModelAccessRequestError: class extends Error {},
  useModelAccessOverview: () => ({
    data: overview,
    isError: overviewError,
    refetch: overviewRefetch,
  }),
  useCredentialBalance: () => ({ data: undefined, isPending: false }),
  useModelAccessMutations: () => ({
    detectClis: { mutate: detect, isPending: false },
    connectCredential: { mutate: vi.fn(), isPending: false },
    discoverCustomModels: { mutate: vi.fn(), isPending: false },
    connectCustomEndpoint: { mutate: vi.fn(), isPending: false },
    replaceCredential: { mutate: vi.fn(), isPending: false },
    recheckCredential: { mutate: vi.fn(), isPending: false },
    disconnectCredential: { mutate: vi.fn(), isPending: false },
    updateSlots: { mutate: updateSlots, isPending: false },
    clearQuota: { mutate: vi.fn(), isPending: false },
    signIn: { mutate: signInMutate, isPending: false },
  }),
}));

vi.mock("../environment/use-open-terminal-pane.ts", () => ({
  useOpenTerminalPane: () => openTerminal,
}));

vi.mock("./use-discovery-refresh.ts", () => ({
  useDiscoveryRefreshOnMount: () => detect(),
}));

function plan(
  codingPlan: CodingPlanReadiness["codingPlan"],
  displayName: string,
  readiness: Omit<ModelReadiness, "checkedAt">,
): CodingPlanReadiness {
  return { codingPlan, displayName, readiness: { ...readiness, checkedAt: Date.now() } };
}

const signIn = plan("claude-code", "Claude Code", {
  state: "sign_in_required",
  codingPlan: "claude-code",
  fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
});
const notFound = (codingPlan: "codex" | "antigravity", name: string) =>
  plan(codingPlan, name, {
    state: "not_found",
    codingPlan,
    fix: { kind: "install", codingPlan, guideUrl: `https://example.com/${codingPlan}` },
  });

function sampleCredential(overrides: Partial<ModelCredentialSummary> = {}): ModelCredentialSummary {
  return {
    id: "cred-1",
    environmentId: "env_local",
    provider: "anthropic",
    mode: "byok_api",
    keyLast4: "4f2a",
    status: "ok",
    checkedAt: Date.UTC(2026, 11, 12, 12, 0),
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const ready = (codingPlan: CodingPlanReadiness["codingPlan"], name: string) =>
  plan(codingPlan, name, { state: "ready", codingPlan, fix: null });

const CHOICES: CodingPlanChoices[] = [
  {
    codingPlan: "claude-code",
    models: [
      { value: "opus", name: "Opus", description: "Most capable for ambitious work" },
      { value: "sonnet", name: "Sonnet", description: "Most efficient for everyday tasks" },
    ],
    efforts: [
      { value: "medium", name: "Medium", description: "Balanced approach" },
      { value: "high", name: "High", description: "Comprehensive implementation" },
    ],
  },
  {
    codingPlan: "codex",
    models: [
      {
        value: "gpt-6-sol",
        name: "GPT-6 Sol",
        efforts: [
          { value: "low", name: "low" },
          { value: "ultra", name: "ultra" },
        ],
      },
    ],
    efforts: [
      { value: "low", name: "low", description: "Fast answers" },
      { value: "medium", name: "medium", description: "Balanced speed and care" },
    ],
  },
];

/** The Bot's saved model: `brain`, which Routines follow. */
function botModel(brain: ModelSlotTarget): ModelSlotConfig {
  return { botId: "bot_1", brain, routineCheap: brain, updatedAt: 1 };
}

const ANTHROPIC_KEY: ModelSlotTarget = {
  mode: "byok_api",
  provider: "anthropic",
  modelId: "claude-sonnet-4-6",
  credentialId: "cred-1",
};

/** Open a value menu (Radix opens on keyboard in jsdom). */
function openMenu(name: RegExp) {
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
}

const onOpenModels = vi.fn();

/** The page of the model, or its row in Settings. */
function Model({ as }: { readonly as: "page" | "row" }) {
  const model = useBotModel({
    environmentId: "env_local",
    botId: "bot_1",
    modelReadiness: undefined,
  });
  return (
    <>
      {as === "page" ? (
        <BotModelPage model={model} computerLabel="this computer" onBack={vi.fn()} />
      ) : (
        <BotModelRow model={model} computerLabel="this computer" onOpenModels={onOpenModels} />
      )}
      <BotModelDialog
        environmentId="env_local"
        botId="bot_1"
        botName="Iris"
        computerLabel="this computer"
        model={model}
      />
    </>
  );
}

const renderSection = () => render(<Model as="page" />);

function overviewWith(partial: Partial<ModelAccessOverviewResponse>): ModelAccessOverviewResponse {
  return {
    environmentId: "env_local",
    credentials: [],
    detectedClis: [],
    codingPlans: [signIn, notFound("codex", "Codex"), notFound("antigravity", "Antigravity")],
    codingPlanChoices: CHOICES,
    quotaWindows: [],
    ...partial,
  };
}

beforeEach(() => {
  updateSlots.mockReset();
  detect.mockReset();
  signInMutate.mockReset();
  openTerminal.mockReset();
  overviewRefetch.mockReset();
  overviewError = false;
  onOpenModels.mockReset();
});

const READY: ModelReadiness = { state: "ready", fix: null, checkedAt: 1 };

describe("The Model page (ADR-0070, decision 0137)", () => {
  test("shows Provider, Model and Thinking rows; with no model the value menus wait for a ready provider", () => {
    overview = overviewWith({
      readiness: { state: "no_model", fix: { kind: "open_model_settings" }, checkedAt: Date.now() },
    });
    const { container } = renderSection();

    expect(screen.getByRole("heading", { name: "Model" })).toBeTruthy();
    expect(
      screen.getByText(
        "Nothing on this computer can answer yet. Choose a provider: sign in to a coding plan or add an API key.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();

    expect(screen.getByRole("button", { name: "Provider: Choose…" })).toBeTruthy();
    expect(screen.getByText("No model")).toBeTruthy();
    const model = screen.getByRole("button", { name: "Model: —" });
    expect(model.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Choose a ready provider first")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Thinking: —" }).hasAttribute("disabled")).toBe(true);

    expect(detect).toHaveBeenCalled();
    const text = container.textContent ?? "";
    for (const retired of ["Brain model slot", "BYOK", "Subscription CLI", "Scan CLIs"]) {
      expect(text).not.toContain(retired);
    }
  });

  test("the Provider menu lists coding plans then API keys with their readiness, and a plan that is not ready can be chosen at Default", () => {
    overview = overviewWith({ credentials: [sampleCredential()] });
    renderSection();

    openMenu(/^Provider/);
    const options = screen.getAllByRole("menuitemradio").map((item) => item.textContent);
    expect(options).toEqual([
      "Claude CodeSign in required",
      "CodexNot found on this computer",
      "AntigravityNot found on this computer",
      "AnthropicAPI key ••••4f2a · Ready",
    ]);
    expect(screen.getByRole("menuitem", { name: "Add provider…" })).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Codex/ }));
    expect(updateSlots).toHaveBeenCalledWith(
      {
        botId: "bot_1",
        brain: {
          mode: "subscription_cli",
          provider: "codex-app-server",
          modelId: "default",
          cliKind: "codex",
        },
      },
      expect.anything(),
    );
  });

  test("Add provider… at the end of the Provider menu opens the Add provider dialog", () => {
    overview = overviewWith({});
    renderSection();

    openMenu(/^Provider/);
    fireEvent.click(screen.getByRole("menuitem", { name: "Add provider…" }));
    expect(screen.getByRole("heading", { name: "Add provider" })).toBeTruthy();
  });

  test("the chosen plan's fix sits on the Provider row: Sign in opens the agent's login on the Bot's computer", () => {
    overview = overviewWith({
      botModel: botModel({
        mode: "subscription_cli",
        provider: "claude-agent-sdk",
        modelId: "default",
        cliKind: "claude-code",
      }),
      readiness: signIn.readiness,
    });
    renderSection();

    expect(screen.getByRole("button", { name: "Provider: Claude Code" })).toBeTruthy();
    expect(screen.getByText("Sign in required")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Model: —" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [codingPlan, handlers] = signInMutate.mock.calls[0] as [
      string,
      { onSuccess: (response: unknown) => void },
    ];
    expect(codingPlan).toBe("claude-code");
    handlers.onSuccess({
      terminal: { coreId: "core_1", address: "t-sign-in" },
      command: "claude auth login",
    });
    expect(openTerminal).toHaveBeenCalledWith({
      environmentId: "env_local",
      coreId: "core_1",
      address: "t-sign-in",
    });
  });

  test("a chosen plan that is not found offers its install guide", () => {
    overview = overviewWith({
      botModel: botModel({
        mode: "subscription_cli",
        provider: "codex-app-server",
        modelId: "default",
        cliKind: "codex",
      }),
    });
    renderSection();

    expect(screen.getByText("Not found on this computer")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Install guide" }).getAttribute("href")).toBe(
      "https://example.com/codex",
    );
  });

  test("a reached limit names its reset and still lets the owner tune Model and Thinking", () => {
    const resetsAt = new Date(2026, 11, 11, 14, 30).getTime();
    const limit = plan("codex", "Codex", {
      state: "limit_reached",
      codingPlan: "codex",
      fix: { kind: "wait_for_reset", resetsAt },
    });
    overview = overviewWith({
      codingPlans: [signIn, limit],
      botModel: botModel({
        mode: "subscription_cli",
        provider: "codex-app-server",
        modelId: "default",
        cliKind: "codex",
      }),
      readiness: limit.readiness,
    });
    renderSection();

    expect(screen.getByText(/^Limit reached · resets /)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Model: Default" }).hasAttribute("disabled")).toBe(
      false,
    );
    expect(screen.queryByText(/Nothing on this computer can answer yet/)).toBeNull();
  });

  test("a ready Codex runs Default (also for its old placeholder ID) and its thinking levels follow the chosen model", () => {
    overview = overviewWith({
      codingPlans: [signIn, ready("codex", "Codex")],
      botModel: botModel({
        mode: "subscription_cli",
        provider: "codex-app-server",
        modelId: "gpt-5-codex",
        cliKind: "codex",
        effort: "medium",
      }),
      readiness: READY,
    });
    renderSection();

    expect(screen.getByText("Coding plan · Ready")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Model: Default" })).toBeTruthy();
    expect(screen.getAllByText("Whatever Codex is set to")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Thinking: medium" })).toBeTruthy();
    expect(screen.getByText("Balanced speed and care")).toBeTruthy();

    openMenu(/^Thinking/);
    expect(
      screen.getAllByRole("menuitemradio").map((item) => item.getAttribute("data-value")),
    ).toEqual(["default", "low", "medium"]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Default/ }));
    expect(updateSlots).toHaveBeenLastCalledWith(
      {
        botId: "bot_1",
        brain: {
          mode: "subscription_cli",
          provider: "codex-app-server",
          modelId: "gpt-5-codex",
          cliKind: "codex",
        },
      },
      expect.anything(),
    );

    // GPT-6 Sol has no `medium`, so choosing it leaves thinking to Codex.
    openMenu(/^Model/);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^GPT-6 Sol/ }));
    expect(updateSlots).toHaveBeenLastCalledWith(
      {
        botId: "bot_1",
        brain: {
          mode: "subscription_cli",
          provider: "codex-app-server",
          modelId: "gpt-6-sol",
          cliKind: "codex",
        },
      },
      expect.anything(),
    );
  });

  test("Claude Code offers its own models and efforts; a new model keeps the thinking level", () => {
    overview = overviewWith({
      codingPlans: [ready("claude-code", "Claude Code")],
      botModel: botModel({
        mode: "subscription_cli",
        provider: "claude-agent-sdk",
        modelId: "claude-sonnet-4-5",
        cliKind: "claude-code",
        effort: "high",
      }),
      readiness: READY,
    });
    renderSection();

    expect(screen.getByRole("button", { name: "Model: Default" })).toBeTruthy();
    openMenu(/^Model/);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Opus/ }));
    expect(updateSlots).toHaveBeenLastCalledWith(
      {
        botId: "bot_1",
        brain: {
          mode: "subscription_cli",
          provider: "claude-agent-sdk",
          modelId: "opus",
          cliKind: "claude-code",
          effort: "high",
        },
      },
      expect.anything(),
    );
  });

  test("Antigravity without listed choices keeps Default for both and disables the menus", () => {
    overview = overviewWith({
      codingPlans: [ready("antigravity", "Antigravity")],
      codingPlanChoices: [],
      botModel: botModel({
        mode: "subscription_cli",
        provider: "antigravity-acp",
        modelId: "antigravity-pro",
        cliKind: "antigravity",
      }),
      readiness: READY,
    });
    renderSection();

    expect(screen.getByRole("button", { name: "Model: Default" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(screen.getByRole("button", { name: "Thinking: Default" }).hasAttribute("disabled")).toBe(
      true,
    );
  });

  test("choosing an API key saves its recommended model", () => {
    overview = overviewWith({ credentials: [sampleCredential()] });
    renderSection();

    openMenu(/^Provider/);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Anthropic/ }));
    expect(updateSlots).toHaveBeenCalledWith(
      { botId: "bot_1", brain: ANTHROPIC_KEY },
      expect.anything(),
    );
  });

  test("a ready API key picks from the curated models and has no thinking level", () => {
    overview = overviewWith({
      credentials: [sampleCredential()],
      botModel: botModel(ANTHROPIC_KEY),
      readiness: READY,
    });
    renderSection();

    expect(screen.getByRole("button", { name: "Provider: Anthropic" })).toBeTruthy();
    expect(screen.getByText("API key ••••4f2a · Ready")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Model: Claude Sonnet 4.6" })).toBeTruthy();
    expect(screen.getByText("Recommended")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Thinking: —" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Not available for API keys")).toBeTruthy();

    openMenu(/^Model/);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Claude Opus 4\.6/ }));
    expect(updateSlots).toHaveBeenCalledWith(
      { botId: "bot_1", brain: { ...ANTHROPIC_KEY, modelId: "claude-opus-4-6" } },
      expect.anything(),
    );
  });

  test("a rejected API key shows Key rejected, and Replace key opens the replace step", () => {
    overview = overviewWith({
      credentials: [sampleCredential({ status: "invalid_key", checkedAt: null })],
      botModel: botModel(ANTHROPIC_KEY),
      readiness: {
        state: "credential_rejected",
        credentialId: "cred-1",
        fix: { kind: "replace_key", credentialId: "cred-1" },
        checkedAt: 1,
      },
    });
    renderSection();

    expect(screen.getByText("Key rejected · ••••4f2a")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Model: —" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(screen.getByRole("heading", { name: "Replace Anthropic key" })).toBeTruthy();
  });

  test("an out-of-credit API key offers Add credit", () => {
    overview = overviewWith({
      credentials: [sampleCredential({ status: "out_of_credit" })],
      botModel: botModel(ANTHROPIC_KEY),
    });
    renderSection();

    expect(screen.getByText("Out of credit · ••••4f2a")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add credit" }).getAttribute("href")).toBe(
      "https://console.anthropic.com/settings/billing",
    );
  });

  test("a custom endpoint is named by its host and shows its own model without a curated menu", () => {
    overview = overviewWith({
      credentials: [
        sampleCredential(),
        sampleCredential({
          id: "cred-custom",
          provider: "custom",
          mode: "custom_https",
          baseUrl: "https://llm.example.com:8443/v1",
          keyLast4: "99aa",
        }),
      ],
      botModel: botModel({
        mode: "custom_https",
        provider: "custom",
        modelId: "qwen2.5-coder",
        credentialId: "cred-custom",
      }),
      readiness: READY,
    });
    renderSection();

    expect(screen.getByRole("button", { name: "Provider: llm.example.com:8443" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Model: qwen2.5-coder" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  test("offers Try again when the overview fails, then replaces a rejected custom endpoint", () => {
    overview = undefined;
    overviewError = true;
    const { rerender } = renderSection();

    expect(screen.getByText("Could not load the models.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(overviewRefetch).toHaveBeenCalledTimes(1);

    overviewError = false;
    overview = overviewWith({
      credentials: [
        sampleCredential({
          id: "cred-custom-bad",
          provider: "custom",
          mode: "custom_https",
          baseUrl: "https://llm.example.com/v1",
          keyLast4: "99aa",
          status: "invalid_key",
        }),
      ],
      botModel: botModel({
        mode: "custom_https",
        provider: "custom",
        modelId: "qwen2.5-coder",
        credentialId: "cred-custom-bad",
      }),
    });
    rerender(<Model as="page" />);
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(screen.getByRole("heading", { name: "Replace llm.example.com key" })).toBeTruthy();
  });
});

describe("Model in Settings (decision 0225)", () => {
  const codexPlan = botModel({
    mode: "subscription_cli",
    provider: "codex-app-server",
    modelId: "default",
    cliKind: "codex",
  });

  test("offers what can answer now, and a choice counts at once", () => {
    overview = overviewWith({
      codingPlans: [signIn, ready("codex", "Codex")],
      credentials: [
        sampleCredential(),
        sampleCredential({ id: "cred-bad", provider: "openai", status: "invalid_key" }),
      ],
      botModel: codexPlan,
      readiness: READY,
    });
    render(<Model as="row" />);
    openMenu(/^Model: Codex$/);
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "CodexYour plan",
      "Claude Sonnet 4.6API key",
    ]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Claude Sonnet/ }));
    expect(updateSlots).toHaveBeenCalledExactlyOnceWith(
      { botId: "bot_1", brain: ANTHROPIC_KEY },
      expect.anything(),
    );
    openMenu(/^Model/);
    fireEvent.click(screen.getByRole("menuitem", { name: "Another model\u2026" }));
    expect(onOpenModels).toHaveBeenCalledOnce();
  });

  test("a plan that cannot answer says why, with the way to fix it", () => {
    overview = overviewWith({
      botModel: botModel({
        mode: "subscription_cli",
        provider: "claude-agent-sdk",
        modelId: "default",
        cliKind: "claude-code",
      }),
      readiness: signIn.readiness,
    });
    render(<Model as="row" />);
    expect(screen.getByRole("button", { name: "Model: Sign in required" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(signInMutate.mock.calls[0]?.[0]).toBe("claude-code");
  });

  test("a rejected key can be replaced from its row", () => {
    overview = overviewWith({
      credentials: [sampleCredential({ status: "invalid_key", checkedAt: null })],
      botModel: botModel(ANTHROPIC_KEY),
    });
    render(<Model as="row" />);
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(screen.getByRole("heading", { name: "Replace Anthropic key" })).toBeTruthy();
  });

  test("models that could not be read can be read again", () => {
    overview = undefined;
    overviewError = true;
    render(<Model as="row" />);
    openMenu(/^Model: Could not load this$/);
    fireEvent.click(screen.getByRole("menuitem", { name: "Try again" }));
    expect(overviewRefetch).toHaveBeenCalledOnce();
  });
});
