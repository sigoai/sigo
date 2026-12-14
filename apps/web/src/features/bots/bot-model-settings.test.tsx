import type {
  CodingPlanReadiness,
  ModelAccessOverviewResponse,
  ModelCredentialSummary,
  ModelReadiness,
} from "@sigo/model-access/contract";
import { fireEvent, render as renderView, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import { BotModelSettingsSection } from "./bot-model-settings.tsx";

function render(ui: ReactElement) {
  const stores = createWorkbenchStores();
  return renderView(ui, {
    wrapper: ({ children }) => (
      <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>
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

vi.mock("../inbox/use-inbox-navigation.ts", () => ({
  useOpenWorkbenchTerminal: () => openTerminal,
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

function overviewWith(partial: Partial<ModelAccessOverviewResponse>): ModelAccessOverviewResponse {
  return {
    environmentId: "env_local",
    credentials: [],
    detectedClis: [],
    codingPlans: [signIn, notFound("codex", "Codex"), notFound("antigravity", "Antigravity")],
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
});

describe("Bot settings, Bot model section (ADR-0070, decision 0132)", () => {
  test("renders a single radio list with Coding plans, API keys, Add provider, noModel guidance, and updated footnote without mode tabs or retired copy", () => {
    overview = overviewWith({
      readiness: { state: "no_model", fix: { kind: "open_model_settings" }, checkedAt: Date.now() },
    });
    const { container } = render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        botName="Iris"
        computerLabel="this computer"
      />,
    );

    expect(screen.getByRole("heading", { name: "Bot model" })).toBeTruthy();
    // No 3-way segmented control (`Coding plan | API key | Custom endpoint`)
    expect(screen.queryByRole("radiogroup", { name: "Bot model type" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Coding plan" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "API key" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Custom endpoint" })).toBeNull();

    // noModel guidance matches DeskBotChat.dc.html
    expect(
      screen.getByText(
        "Nothing on this computer can answer yet. Sign in to a coding plan, or add a provider with your API key.",
      ),
    ).toBeTruthy();

    // Single radiogroup contains Coding plans, API keys heading, and Add provider row
    const group = screen.getByRole("radiogroup", { name: "Bot model" });
    expect(within(group).getByText("Coding plans")).toBeTruthy();
    expect(within(group).getByText("API keys")).toBeTruthy();
    expect(
      within(group).getByRole("radio", { name: "Claude Code" }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(within(group).getByText("Sign in required")).toBeTruthy();
    expect(within(group).getAllByText("Not found")).toHaveLength(2);
    expect(within(group).getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(
      within(group).getAllByRole("link", { name: "Install guide" })[0]?.getAttribute("href"),
    ).toBe("https://example.com/codex");
    expect(within(group).getByRole("button", { name: "Add provider" })).toBeTruthy();

    // Footnote matches DeskBotChat.dc.html
    expect(
      screen.getByText(
        /Coding plans checked on this computer just now\. API keys stay on that computer\. Routines use the same model\./,
      ),
    ).toBeTruthy();
    expect(detect).toHaveBeenCalled();

    const text = container.textContent ?? "";
    for (const retired of [
      "Brain model slot",
      "BYOK",
      "Subscription CLI",
      "Hosted",
      "Scan CLIs",
      "Verify & save",
      "Add custom endpoint",
    ]) {
      expect(text).not.toContain(retired);
    }
  });

  test("a coding plan that is not ready can still be chosen as the Bot model", () => {
    overview = overviewWith({});
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));

    expect(updateSlots).toHaveBeenCalledWith(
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
  });

  test("the selected coding plan is checked and a reached limit names its reset", () => {
    const resetsAt = new Date(2026, 11, 11, 14, 30).getTime();
    overview = overviewWith({
      codingPlans: [
        signIn,
        plan("codex", "Codex", {
          state: "limit_reached",
          codingPlan: "codex",
          fix: { kind: "wait_for_reset", resetsAt },
        }),
        notFound("antigravity", "Antigravity"),
      ],
      botModel: {
        botId: "bot_1",
        brain: {
          mode: "subscription_cli",
          provider: "codex-app-server",
          modelId: "m",
          cliKind: "codex",
        },
        routineCheap: {
          mode: "subscription_cli",
          provider: "codex-app-server",
          modelId: "m",
          cliKind: "codex",
        },
        updatedAt: 1,
      },
    });
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    expect(screen.getByRole("radio", { name: "Codex" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/^Limit reached · resets /)).toBeTruthy();
    expect(screen.queryByText(/Nothing on this computer can answer yet/)).toBeNull();
  });

  test("Sign in opens the terminal on the Bot's computer that runs the agent's login command", () => {
    overview = overviewWith({});
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "Bot model" });
    fireEvent.click(within(group).getByRole("button", { name: "Sign in" }));

    expect(signInMutate).toHaveBeenCalledTimes(1);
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

  test("clicking Add provider at the end of the radio list opens the Add provider dialog", () => {
    overview = overviewWith({});
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        botName="Iris"
        computerLabel="this computer"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
    expect(screen.getByRole("heading", { name: "Add provider" })).toBeTruthy();
  });

  test("shows connected API key rows with last4 and verified date, and hides Model picker until selected", () => {
    overview = overviewWith({
      credentials: [sampleCredential()],
      botModel: {
        botId: "bot_1",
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
        updatedAt: 1,
      },
    });
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "Bot model" });
    const anthropicRadio = within(group).getByRole("radio", { name: "Anthropic" });
    expect(anthropicRadio.getAttribute("aria-checked")).toBe("false");
    expect(within(group).getByText(/API key ••••4f2a · verified Dec 12/)).toBeTruthy();
    expect(within(group).queryByRole("button", { name: /^Model/ })).toBeNull();

    // Selecting the API key row updates the Bot slot to the provider's recommended model
    fireEvent.click(anthropicRadio);
    expect(updateSlots).toHaveBeenCalledWith(
      {
        botId: "bot_1",
        brain: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-6",
          credentialId: "cred-1",
        },
      },
      expect.anything(),
    );
  });

  test("shows inline curated Model picker under the selected API key row with recommended marker and switches model immediately", () => {
    overview = overviewWith({
      credentials: [sampleCredential()],
      botModel: {
        botId: "bot_1",
        brain: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-6",
          credentialId: "cred-1",
        },
        routineCheap: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-6",
          credentialId: "cred-1",
        },
        updatedAt: 1,
      },
    });
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "Bot model" });
    expect(
      within(group).getByRole("radio", { name: "Anthropic" }).getAttribute("aria-checked"),
    ).toBe("true");

    const pickerTrigger = within(group).getByRole("button", { name: /^Model/ });
    expect(pickerTrigger.textContent).toContain("Claude Sonnet 4.6");

    // Open the curated model picker menu (Radix DropdownMenu opens on pointerDown or keyboard)
    fireEvent.keyDown(pickerTrigger, { key: "Enter" });
    const sonnetItem = screen.getByRole("menuitemradio", { name: /Claude Sonnet 4\.6/ });
    expect(sonnetItem.textContent).toContain("Recommended");
    const opusItem = screen.getByRole("menuitemradio", { name: /Claude Opus 4\.6/ });
    fireEvent.click(opusItem);

    expect(updateSlots).toHaveBeenCalledWith(
      {
        botId: "bot_1",
        brain: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-opus-4-6",
          credentialId: "cred-1",
        },
      },
      expect.anything(),
    );
  });

  test("a rejected API key shows Key rejected with last4, hides the Model picker, and Replace key opens AddProviderDialog directly on the replace step", () => {
    overview = overviewWith({
      credentials: [
        sampleCredential({
          status: "invalid_key",
          checkedAt: null,
        }),
      ],
      botModel: {
        botId: "bot_1",
        brain: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-6",
          credentialId: "cred-1",
        },
        routineCheap: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-6",
          credentialId: "cred-1",
        },
        updatedAt: 1,
      },
    });
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        botName="Iris"
        computerLabel="this computer"
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "Bot model" });
    expect(
      within(group).getByRole("radio", { name: "Anthropic" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(group).getByText("Key rejected · ••••4f2a")).toBeTruthy();
    expect(within(group).queryByRole("button", { name: /^Model/ })).toBeNull();

    fireEvent.click(within(group).getByRole("button", { name: "Replace key" }));
    expect(screen.getByRole("heading", { name: "Replace Anthropic key" })).toBeTruthy();
  });

  test("an out-of-credit API key shows Out of credit with Add credit link", () => {
    overview = overviewWith({
      credentials: [
        sampleCredential({
          status: "out_of_credit",
        }),
      ],
      botModel: {
        botId: "bot_1",
        brain: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-6",
          credentialId: "cred-1",
        },
        routineCheap: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-6",
          credentialId: "cred-1",
        },
        updatedAt: 1,
      },
    });
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    expect(screen.getByText("Out of credit · ••••4f2a")).toBeTruthy();
    const creditLink = screen.getByRole("link", { name: "Add credit" });
    expect(creditLink.getAttribute("href")).toBe("https://console.anthropic.com/settings/billing");
  });

  test("lists multiple connected providers including a custom endpoint named by host without a curated picker", () => {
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
      botModel: {
        botId: "bot_1",
        brain: {
          mode: "custom_https",
          provider: "custom",
          modelId: "qwen2.5-coder",
          credentialId: "cred-custom",
        },
        routineCheap: {
          mode: "custom_https",
          provider: "custom",
          modelId: "qwen2.5-coder",
          credentialId: "cred-custom",
        },
        updatedAt: 1,
      },
    });
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "Bot model" });
    expect(
      within(group).getByRole("radio", { name: "Anthropic" }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(group)
        .getByRole("radio", { name: "llm.example.com:8443" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(group).getByText("API key ••••99aa · verified Dec 12")).toBeTruthy();
    expect(within(group).queryByRole("button", { name: /^Model/ })).toBeNull();
  });

  test("offers a Try again retry control when the overview query fails and supports replacing rejected custom endpoints", () => {
    overview = undefined;
    overviewError = true;
    const { rerender } = render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    expect(screen.getByText("Could not load the Bot model.")).toBeTruthy();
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
    });
    rerender(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(screen.getByRole("heading", { name: "Replace llm.example.com key" })).toBeTruthy();
  });
});
