import type {
  CodingPlanReadiness,
  ModelAccessOverviewResponse,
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
const upsertCredential = vi.fn();
const detect = vi.fn();
const signInMutate = vi.fn();
const openTerminal = vi.fn();
let overview: ModelAccessOverviewResponse;

vi.mock("./model-access-api.ts", () => ({
  ModelAccessRequestError: class extends Error {},
  useModelAccessOverview: () => ({ data: overview, isError: false, refetch: vi.fn() }),
  useModelAccessMutations: () => ({
    detectClis: { mutate: detect, isPending: false },
    upsertCredential: { mutate: upsertCredential, isPending: false },
    deleteCredential: { mutate: vi.fn(), isPending: false },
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
  upsertCredential.mockReset();
  detect.mockReset();
  signInMutate.mockReset();
  openTerminal.mockReset();
});

describe("Bot settings, Bot model section (decisions 0122, 0132)", () => {
  test("lists each coding plan in one list with its readiness and fix, without mode tabs or retired copy", () => {
    overview = overviewWith({
      readiness: { state: "no_model", fix: { kind: "open_model_settings" }, checkedAt: Date.now() },
    });
    const { container } = render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    expect(screen.getByRole("heading", { name: "Bot model" })).toBeTruthy();
    for (const label of ["Coding plan", "API key", "Custom endpoint"]) {
      expect(screen.queryByRole("radio", { name: label })).toBeNull();
    }
    expect(
      screen.getByText(
        "Nothing on this computer can answer yet. Sign in to a coding plan or add a provider.",
      ),
    ).toBeTruthy();
    const plans = screen.getByRole("radiogroup", { name: "Bot model" });
    const claude = within(plans).getByRole("radio", { name: "Claude Code" });
    expect(claude.getAttribute("aria-checked")).toBe("false");
    expect(within(plans).getByText("Sign in required")).toBeTruthy();
    expect(within(plans).getAllByText("Not found")).toHaveLength(2);
    expect(within(plans).getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(
      within(plans).getAllByRole("link", { name: "Install guide" })[0]?.getAttribute("href"),
    ).toBe("https://example.com/codex");
    expect(screen.getByText("Routines use the same model.")).toBeTruthy();
    expect(detect).toHaveBeenCalled();

    const text = container.textContent ?? "";
    for (const retired of ["Brain model slot", "BYOK", "Subscription CLI", "Hosted", "Scan CLIs"]) {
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
    expect(screen.queryByText(/can answer yet/)).toBeNull();
  });

  test("a rejected API key shows Key rejected and offers Replace key", () => {
    overview = overviewWith({
      credentials: [
        {
          id: "cred-1",
          environmentId: "env_local",
          label: "Work Anthropic",
          provider: "anthropic",
          mode: "byok_api",
          modelId: "claude-sonnet-4-5",
          keyHint: "sk-a...4f2a",
          verifiedAt: null,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      botModel: {
        botId: "bot_1",
        brain: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-5",
          credentialId: "cred-1",
        },
        routineCheap: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-5",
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

    const row = screen.getByRole("radio", { name: "Work Anthropic" });
    expect(row.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Key rejected")).toBeTruthy();
    expect(screen.getByText("claude-sonnet-4-5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(screen.getByLabelText("API key", { selector: "input" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Provider" })).toBeNull();
  });

  test("a verified API key reads API key with its last four characters", () => {
    overview = overviewWith({
      credentials: [
        {
          id: "cred-2",
          environmentId: "env_local",
          label: "Anthropic key",
          provider: "anthropic",
          mode: "byok_api",
          modelId: "claude-sonnet-4-5",
          keyHint: "sk-a...4f2a",
          verifiedAt: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    expect(screen.getByText("API key ••••4f2a")).toBeTruthy();
    expect(screen.queryByText("claude-sonnet-4-5")).toBeNull();
  });

  test("Add provider… opens one form that saves an API key or a custom endpoint", () => {
    overview = overviewWith({});
    render(
      <BotModelSettingsSection
        environmentId="env_local"
        botId="bot_1"
        computerLabel="this computer"
      />,
    );

    const add = screen.getByRole("button", { name: "Add provider…" });
    expect(add.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(add);
    expect(add.getAttribute("aria-expanded")).toBe("true");

    fireEvent.change(screen.getByRole("combobox", { name: "Provider" }), {
      target: { value: "custom" },
    });
    fireEvent.change(screen.getByLabelText("Endpoint URL"), {
      target: { value: "https://api.example.com/v1" },
    });
    fireEvent.change(screen.getByLabelText("API key", { selector: "input" }), {
      target: { value: "sk-custom-1234" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify & save" }));

    expect(upsertCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "custom_https",
        provider: "custom",
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-custom-1234",
      }),
      expect.anything(),
    );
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

    const plans = screen.getByRole("radiogroup", { name: "Bot model" });
    fireEvent.click(within(plans).getByRole("button", { name: "Sign in" }));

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
});
