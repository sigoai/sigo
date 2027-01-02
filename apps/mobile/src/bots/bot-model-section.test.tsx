import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import {
  codingPlanTarget,
  type CodingPlanReadiness,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { Alert, Linking } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import { byTestID, press, render, shows, textOf } from "../test/chat-harness.ts";
import { BotModelSection } from "./bot-model-section.tsx";
import type { ModelRow } from "./model-rows.tsx";

/** What the computer of the Bot was asked, and what it cannot do now. */
const computer = vi.hoisted(() => ({
  overview: undefined as unknown,
  requests: [] as { method: string; body: Record<string, unknown> }[],
  failing: new Set<string>(),
  /** While set, the computer does not say that the model is saved. */
  saving: undefined as Promise<void> | undefined,
}));
const sheet = vi.hoisted(() => ({ present: vi.fn(async () => undefined), cancel: vi.fn() }));

vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", async () =>
  (await import("../test/bot-chat.tsx")).safeAreaMock(),
);
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));
vi.mock("../ui/index.ts", async () => ({
  ...(await (await import("../test/bot-chat.tsx")).uiMock()),
  useSheet: () => sheet,
}));
vi.mock("./add-provider/index.ts", () => ({
  AddProviderSheet: "AddProviderSheet",
  ProviderMarkIcon: "ProviderMarkIcon",
}));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => ({
    id: "env-key",
    rpc: createFakeRpcClient(async ({ method, input: body }) => {
      computer.requests.push({ method, body });
      if (computer.failing.has(method)) throw new Error("Network unavailable");
      if (method === "UpdateSlots") await computer.saving;
      if (method === "GetOverview") return computer.overview;
      if (method === "StartCodingPlanSignIn")
        return {
          terminal: { coreId: "core_1", terminalId: "t-sign-in" },
          command: "claude auth login",
        };
      if (method === "DetectCliAgents")
        return { detectedClis: [], recommendedCodingCli: "claude-code" };
      return {
        slots: { botId: "bot_1", brain: body["brain"], updatedAt: 1 },
        readiness: { state: "ready", fix: null, checkedAt: 1 },
      };
    }),
  }),
}));

afterEach(() => {
  computer.requests.length = 0;
  computer.failing.clear();
  computer.saving = undefined;
  vi.clearAllMocks();
});

const asked = (method: string) =>
  computer.requests.filter((request) => request.method === method).map(({ body }) => body);

const codex: CodingPlanReadiness = {
  codingPlan: "codex",
  displayName: "Codex",
  readiness: { state: "ready", codingPlan: "codex", fix: null, checkedAt: 1 },
};
const signedOut: CodingPlanReadiness = {
  codingPlan: "claude-code",
  displayName: "Claude Code",
  readiness: {
    state: "sign_in_required",
    codingPlan: "claude-code",
    fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
    checkedAt: 1,
  },
};
const missing: CodingPlanReadiness = {
  ...codex,
  readiness: {
    state: "not_found",
    codingPlan: "codex",
    fix: { kind: "install", codingPlan: "codex", guideUrl: "https://example.com/codex" },
    checkedAt: 1,
  },
};
const key: ModelCredentialSummary = {
  id: "cred_1",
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
const sonnet = {
  mode: "byok_api",
  provider: "anthropic",
  modelId: "claude-sonnet-4-6",
  credentialId: key.id,
} as const;

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

async function open(overview: Partial<ModelAccessOverviewResponse>) {
  computer.overview = {
    environmentId: "env_local",
    credentials: [],
    detectedClis: [],
    codingPlans: [],
    quotaWindows: [],
    ...overview,
  };
  const onOpenTerminal = vi.fn();
  const root = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <BotModelSection
        service={new URL("https://sigo.example")}
        environmentId="env_local"
        botId="bot_1"
        botName="Iris"
        computerLabel="this computer"
        onOpenTerminal={onOpenTerminal}
      />
    </QueryClientProvider>,
  );
  await settle();
  return {
    root,
    onOpenTerminal,
    row: (id: string) => byTestID(root, id).props,
    /** What the menu of a row shows as chosen, and what it offers. */
    chosen: (row: ModelRow) => byTestID(root, `model-${row}-menu`).props.value,
    offered: (row: ModelRow) =>
      byTestID(root, `model-${row}-menu`).props.options.map(
        ({ label }: { readonly label: string }) => label,
      ),
    pick: async (row: ModelRow, value: string) => {
      act(() => byTestID(root, `model-${row}-menu`).props.onSelect(value));
      await settle();
    },
    tap: async (id: string) => {
      act(() => byTestID(root, id).props.onPress());
      await settle();
    },
  };
}

describe("BotModelSection (IOSBotChat model)", () => {
  it("leads what cannot answer to its fix, and never gives it to the Bot", async () => {
    const { root, row, tap, onOpenTerminal } = await open({
      codingPlans: [signedOut, missing],
      readiness: { state: "no_model", fix: { kind: "open_model_settings" }, checkedAt: 1 },
    });
    expect(textOf(root.container)).toContain("Nothing on this computer can answer yet.");
    // Opening the page looks again for the agents of the computer.
    expect(asked("DetectCliAgents")).toHaveLength(1);

    expect(row("model-fix-plan:claude-code").accessibilityRole).toBe("button");
    expect(row("model-fix-plan:claude-code").accessibilityLabel).toMatch(
      /^Claude Code\..*Sign in$/,
    );
    await tap("model-fix-plan:claude-code");
    expect(asked("StartCodingPlanSignIn")).toEqual([{ codingPlan: "claude-code" }]);
    expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith(
      { environmentId: "env_local", coreId: "core_1", terminalId: "t-sign-in" },
      "Sign in to Claude Code",
    );
    await tap("model-fix-plan:codex");
    expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith("https://example.com/codex");
    expect(asked("UpdateSlots")).toEqual([]);
  });

  it("changes to the provider that is chosen, and says when that did not work", async () => {
    const { root, chosen, offered, pick } = await open({ codingPlans: [codex, signedOut] });
    // What cannot answer is below, with its fix.
    expect(offered("provider")).toEqual(["Codex"]);
    expect(chosen("provider")).toBe("");
    expect(shows(root, "model-model")).toBe(false);
    await pick("provider", "plan:codex");
    expect(asked("UpdateSlots")).toMatchObject([
      {
        botId: "bot_1",
        brain: { mode: "subscription_cli", cliKind: "codex", provider: "codex-app-server" },
      },
    ]);
    expect(Alert.alert).not.toHaveBeenCalled();

    const away = await open({ codingPlans: [codex] });
    computer.failing.add("UpdateSlots");
    await away.pick("provider", "plan:codex");
    expect(Alert.alert).toHaveBeenCalledExactlyOnceWith(
      "Could not change the model",
      "Check the connection to this Bot and try again.",
    );
  });

  it("shows the choice while the computer saves it, and takes it back if that fails", async () => {
    const { root, chosen, pick } = await open({
      credentials: [key],
      botModel: { botId: "bot_1", brain: sonnet, updatedAt: 1 },
    });
    const saving = () =>
      root.container.queryAll(({ props }) => props["accessibilityLabel"] === "Saving").length > 0;
    const { promise, reject } = Promise.withResolvers<void>();
    computer.saving = promise;
    await pick("model", "key:cred_1/claude-opus-4-6");
    await act(() =>
      vi.waitFor(() => {
        expect(chosen("model")).toBe("key:cred_1/claude-opus-4-6");
        expect(saving()).toBe(true);
      }),
    );

    await act(async () => reject(new Error("Network unavailable")));
    await act(() =>
      vi.waitFor(() => {
        expect(chosen("model")).toBe("key:cred_1/claude-sonnet-4-6");
        expect(saving()).toBe(false);
        expect(Alert.alert).toHaveBeenCalledOnce();
      }),
    );
  });

  it("offers the models of the key in use", async () => {
    const { root, chosen, pick } = await open({
      credentials: [key],
      codingPlans: [codex],
      botModel: { botId: "bot_1", brain: sonnet, updatedAt: 1 },
    });
    // A key has no levels.
    expect(shows(root, "model-thinking")).toBe(false);
    expect(chosen("provider")).toBe("key:cred_1");
    // What is in use already is not sent again.
    await pick("provider", "key:cred_1");
    await pick("model", "key:cred_1/claude-sonnet-4-6");
    await pick("model", "key:cred_1/claude-opus-4-6");
    expect(asked("UpdateSlots")).toEqual([
      { botId: "bot_1", brain: { ...sonnet, modelId: "claude-opus-4-6" } },
    ]);
  });

  it("offers the models and the levels of the plan in use", async () => {
    const { offered, pick } = await open({
      codingPlans: [codex],
      codingPlanChoices: [
        {
          codingPlan: "codex",
          models: [
            { value: "sol", name: "Sol", description: "Fast" },
            { value: "luna", name: "Luna", description: "Small" },
          ],
          efforts: [{ value: "high", name: "High", description: "For hard problems" }],
        },
      ],
      botModel: {
        botId: "bot_1",
        brain: { ...codingPlanTarget("codex"), modelId: "sol", effort: "high" },
        updatedAt: 1,
      },
    });
    expect(offered("model")).toEqual(["Default", "Sol", "Luna"]);
    expect(offered("thinking")).toEqual(["Default", "High"]);
    await pick("model", "plan:codex/luna");
    // The level stays, because the other model has it too.
    expect(asked("UpdateSlots")).toMatchObject([{ brain: { modelId: "luna", effort: "high" } }]);

    // The computer of this test keeps what it had.
    computer.requests.length = 0;
    await pick("thinking", "high");
    expect(asked("UpdateSlots")).toEqual([]);
    await pick("thinking", "default");
    expect(asked("UpdateSlots")).toMatchObject([{ brain: { modelId: "sol" } }]);
    expect(asked("UpdateSlots")[0]?.["brain"]).not.toHaveProperty("effort");
  });

  it("asks for a new key in place of a rejected one", async () => {
    const { root, row, tap } = await open({
      credentials: [{ ...key, status: "invalid_key" }],
      botModel: { botId: "bot_1", brain: sonnet, updatedAt: 1 },
    });
    expect(row("model-fix-key:cred_1").accessibilityLabel).toMatch(/Replace key$/);
    expect(textOf(byTestID(root, "model-provider"))).toContain("Key rejected");
    const provider = () => root.container.queryAll(({ type }) => type === "AddProviderSheet")[0];
    await tap("model-fix-key:cred_1");
    expect(sheet.present).toHaveBeenCalledOnce();
    expect(provider()?.props).toMatchObject({
      initialStep: "replace",
      initialCredentialId: "cred_1",
    });
    await press(root, "Add provider\u2026");
    expect(sheet.present).toHaveBeenCalledTimes(2);
    expect(provider()?.props).toMatchObject({
      initialStep: "list",
      initialCredentialId: undefined,
    });
  });

  it("says when the models could not be read, and reads them again", async () => {
    computer.failing.add("GetOverview");
    const { root, tap } = await open({ codingPlans: [codex] });
    expect(textOf(root.container)).toContain("Could not read the models of this computer.");
    computer.failing.clear();
    await tap("bot-model-retry");
    expect(shows(root, "model-provider-menu")).toBe(true);
  });
});
