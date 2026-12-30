import type { CreateBotRequest } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { codingPlanTarget, type ModelSlotTarget } from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { byTestID, press, render, shows, textOf } from "../test/chat-harness.ts";
import { NewBotBody, type NewBotProps } from "./new-bot-sheet.tsx";

/** What each computer has. One that is missing here does not answer. */
const computers = vi.hoisted(() => ({ overviews: {} as Record<string, unknown> }));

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
  sheetBodyListMaxHeight: () => 600,
}));
vi.mock("./add-provider/index.ts", () => ({ ProviderMarkIcon: "ProviderMarkIcon" }));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: (_service: URL, id: string) => ({
    id,
    rpc: createFakeRpcClient(({ method }) => {
      if (method === "DetectCliAgents")
        return { detectedClis: [], recommendedCodingCli: "claude-code" };
      if (!computers.overviews[id]) throw new Error("Network unavailable");
      return computers.overviews[id];
    }),
  }),
}));

afterEach(() => {
  computers.overviews = {};
});

const level = (value: string, name: string) => ({ value, name, description: "" });
const overview = (plans: readonly ("codex" | "claude-code")[]) => ({
  environmentId: "env",
  credentials: [],
  detectedClis: [],
  quotaWindows: [],
  codingPlans: plans.map((codingPlan) => ({
    codingPlan,
    displayName: codingPlan === "codex" ? "Codex" : "Claude Code",
    readiness: { state: "ready", codingPlan, fix: null, checkedAt: 1 },
  })),
  codingPlanChoices: plans.map((codingPlan) => ({
    codingPlan,
    models: [level(`${codingPlan}-big`, "Big")],
    efforts: [level("high", "High")],
  })),
});

const usage = (overrides: Partial<CloudUsageSummary>): CloudUsageSummary => ({
  accountId: "acct_1",
  day: "2026-12-11",
  plan: "free",
  limitSeconds: 0,
  usedSeconds: 0,
  remainingSeconds: 0,
  usageRatio: 0,
  warning80: false,
  exhausted: true,
  resetsAt: "2026-12-12T00:00:00.000Z",
  environments: [],
  ...overrides,
});

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

async function open(first: Partial<NewBotProps>) {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const onCreate = vi.fn<
    (id: string, request: CreateBotRequest, brain: ModelSlotTarget | undefined) => Promise<string>
  >(async () => "bot-1");
  const queries = createTestQueryClient();
  const body = (props: Partial<NewBotProps>) => (
    <QueryClientProvider client={queries}>
      <NewBotBody
        service={new URL("https://sigo.example")}
        computers={[{ id: "local-1", name: "MacBook Pro", online: true }]}
        existingCount={0}
        onClose={onClose}
        onCreate={onCreate}
        onCreated={onCreated}
        {...first}
        {...props}
      />
    </QueryClientProvider>
  );
  const root = render(body({}));
  await vi.waitFor(async () => {
    await settle();
    expect(textOf(root.container)).not.toContain("Looking");
  });
  return {
    root,
    onCreate,
    onCreated,
    show: (props: Partial<NewBotProps>) => act(() => root.render(body(props))),
    get: (id: string) => byTestID(root, id).props,
    note: (id: string) => textOf(byTestID(root, id)),
    tap: async (id: string) => {
      act(() => byTestID(root, id).props.onPress());
      await vi.waitFor(async () => {
        await settle();
        expect(textOf(root.container)).not.toContain("Looking");
      });
    },
  };
}

describe("NewBotBody (IOSBotNew)", () => {
  it("locks the cloud computer on Free, and offers Pro only where it can be bought", async () => {
    const onUpgrade = vi.fn();
    const { root, note, tap, show } = await open({ cloudUsage: usage({}), onUpgrade });
    expect(note("new-bot-place")).toContain("MacBook Pro");
    await tap("new-bot-place");
    expect(byTestID(root, "new-bot-cloud").props.onPress).toBeUndefined();
    expect(note("new-bot-cloud")).toContain("Not on Free");
    await press(root, "Upgrade to Pro");
    expect(onUpgrade).toHaveBeenCalledOnce();

    // Without a purchase channel the lock keeps its reason.
    show({ cloudUsage: undefined, onUpgrade: undefined });
    expect(shows(root, "new-bot-upgrade-link")).toBe(false);
    expect(note("new-bot-cloud")).toContain("Not on Free");
  });

  it("starts a cloud computer for the first Bot on it while no own computer is online", async () => {
    const onProvisionCloud = vi.fn(async () => "cloud-auto-1");
    const { root, onCreate, onCreated, note } = await open({
      computers: [{ id: "local-1", name: "MacBook Pro", online: false }],
      cloudUsage: usage({
        plan: "pro",
        limitSeconds: 3_600,
        usedSeconds: 720,
        remainingSeconds: 2_880,
        usageRatio: 0.2,
        exhausted: false,
      }),
      onProvisionCloud,
    });
    expect(note("new-bot-place")).toContain("Cloud computer");
    expect(note("new-bot-means")).toContain("Pro \u00b7 48 min left today");
    // What is ready there is not known here.
    expect(shows(root, "new-bot-model")).toBe(false);
    await press(root, "Create Bot");
    expect(onProvisionCloud).toHaveBeenCalledOnce();
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(
      "cloud-auto-1",
      expect.objectContaining({
        name: "Nova",
        preset: "blank",
        responsibility: "",
        runtime: "cloud",
        agentDriver: "claude-code",
      }),
      undefined,
    );
    expect(onCreated).toHaveBeenCalledExactlyOnceWith("cloud-auto-1", "bot-1");
  });

  it("offers the next plan once the cloud time of the day is used up", async () => {
    const { get, note, tap } = await open({
      cloudUsage: usage({ plan: "pro", limitSeconds: 3_600, usedSeconds: 3_600 }),
      onUpgrade: vi.fn(),
    });
    await tap("new-bot-place");
    expect(note("new-bot-cloud")).toContain("Today's cloud time used up");
    expect(get("new-bot-computer-local-1").accessibilityState).toEqual({ checked: true });
    expect(note("new-bot-upgrade-link")).toBe("Upgrade to Max");
  });

  it("is answered already, and leaves the model to the computer when nothing was changed", async () => {
    computers.overviews["local-2"] = overview(["codex"]);
    const { root, onCreate, get, note } = await open({
      computers: [
        { id: "local-1", name: "MacBook Pro", online: false },
        { id: "local-2", name: "Mac Studio", online: true },
      ],
    });
    expect(get("new-bot-place").accessibilityLabel).toBe("Computer: Mac Studio");
    expect(get("new-bot-model").accessibilityLabel).toBe("Model: Codex \u00b7 Default");
    expect(get("new-bot-thinking").accessibilityLabel).toBe("Thinking: Default");
    expect(note("new-bot-means")).toBe("Works while Mac Studio is awake, on your Codex plan.");
    act(() => get("new-bot-name-input").onChangeText("   "));
    expect(get("new-bot-submit").disabled).toBe(true);
    act(() => get("new-bot-name-input").onChangeText("Atlas"));
    await press(root, "Create Bot");
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(
      "local-2",
      expect.objectContaining({ name: "Atlas", runtime: "local" }),
      undefined,
    );
  });

  it("creates it with the model and the level that were chosen", async () => {
    computers.overviews["local-1"] = overview(["codex", "claude-code"]);
    const { root, onCreate, get, tap } = await open({});
    expect(get("new-bot-model").accessibilityLabel).toBe("Model: Claude Code \u00b7 Default");
    await tap("new-bot-model");
    await tap("model-plan:codex/codex-big");
    await tap("new-bot-thinking");
    await tap("thinking-high");
    expect(get("new-bot-model").accessibilityLabel).toBe("Model: Big");
    expect(get("new-bot-thinking").accessibilityLabel).toBe("Thinking: High");
    await press(root, "Create Bot");
    expect(onCreate.mock.calls[0]?.[2]).toEqual({
      ...codingPlanTarget("codex"),
      modelId: "codex-big",
      effort: "high",
    });
  });

  it("asks another computer for its own models, and forgets what was chosen on the first", async () => {
    computers.overviews["local-1"] = overview(["codex"]);
    computers.overviews["local-2"] = overview(["claude-code"]);
    const { root, onCreate, get, tap } = await open({
      computers: [
        { id: "local-1", name: "MacBook Pro", online: true },
        { id: "local-2", name: "Mac Studio", online: true },
      ],
    });
    await tap("new-bot-model");
    await tap("model-plan:codex/codex-big");
    await tap("new-bot-place");
    await tap("new-bot-computer-local-2");
    expect(get("new-bot-model").accessibilityLabel).toBe("Model: Claude Code \u00b7 Default");
    await press(root, "Create Bot");
    expect(onCreate).toHaveBeenCalledExactlyOnceWith("local-2", expect.anything(), undefined);
  });

  it("asks again when the computer did not say what it has", async () => {
    const { get, note, tap } = await open({});
    expect(get("new-bot-model").accessibilityLabel).toBe("Model: Try again");
    expect(note("new-bot-means")).toBe("Works while MacBook Pro is awake.");
    computers.overviews["local-1"] = overview([]);
    await tap("new-bot-model");
    expect(get("new-bot-model").accessibilityLabel).toBe("Model: Choose\u2026");
    expect(note("new-bot-means")).toContain("cannot answer before it has one");
    await tap("new-bot-model");
    expect(note("new-bot")).toContain("Nothing on MacBook Pro can answer yet.");
  });

  it("stays open and says so when the Bot was not created", async () => {
    const { root, onCreated } = await open({
      onCreate: async () => {
        throw new Error("Offline");
      },
    });
    await press(root, "Create Bot");
    expect(textOf(byTestID(root, "new-bot-error"))).toContain("Could not create Bot right now.");
    expect(onCreated).not.toHaveBeenCalled();
  });
});
