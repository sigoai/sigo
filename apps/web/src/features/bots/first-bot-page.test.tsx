import type { BotSummary, FirstBot } from "@sigo/bots/contract";
import type { ModelReadiness } from "@sigo/model-access/contract";
import { act, fireEvent, render as renderView, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { ModalStackProvider } from "../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../ui/modal-stack-store.ts";
import { FirstBotPage } from "./first-bot-page.tsx";

const fake = vi.hoisted(() => ({
  bots: [] as unknown[],
  firstBot: undefined as unknown,
  offline: false,
  unavailable: [] as unknown[],
  local: false,
  openSettings: vi.fn(),
  send: vi.fn(),
  pending: false,
  overviewAsked: vi.fn(),
  toast: vi.fn(),
  drafts: new Map<string, string>(),
}));

vi.mock("./bots-api.ts", () => ({
  useAccountBots: () => ({
    bots: fake.bots,
    firstBots: new Map(fake.firstBot ? [["env-1", fake.firstBot]] : []),
    presenceByEnv: new Map([["env-1", { computerName: "Mac mini", offline: fake.offline }]]),
    unavailable: fake.unavailable,
    status: "ready",
    retry: vi.fn(),
  }),
  useBotComputer: () => ({ cloudEnv: undefined }),
  useFirstBotMessage: () => ({ mutateAsync: fake.send, isPending: fake.pending }),
}));

vi.mock("../environment/environment-context.ts", async (original) => ({
  ...(await original<typeof import("../environment/environment-context.ts")>()),
  useEnvironmentContext: () => ({ environmentId: "env-1", local: fake.local }),
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fake.openSettings,
}));

vi.mock("./model-access-api.ts", () => ({
  useModelAccessOverview: (_environment: string, _bot: string | undefined, enabled: boolean) => {
    if (enabled) fake.overviewAsked();
    return { data: undefined, refetch: vi.fn(async () => ({ data: undefined })) };
  },
  useModelAccessMutations: () => ({
    detectClis: { mutate: fake.overviewAsked, isPending: false },
    signIn: { mutate: vi.fn(), isPending: false },
  }),
}));

vi.mock("./use-discovery-refresh.ts", () => ({
  useDiscoveryRefreshOnFocus: (_environment: string, enabled: boolean) => {
    if (enabled) fake.overviewAsked();
  },
}));

vi.mock("../environment/use-open-terminal-pane.ts", () => ({
  useOpenTerminalPane: () => vi.fn(),
}));

vi.mock("./bot-draft-storage.ts", async () => {
  const { useState } = await import("react");
  return {
    useBotDraft(_environment: string, bot: string) {
      const [, redraw] = useState(0);
      return [
        fake.drafts.get(bot) ?? "",
        (value: string) => {
          fake.drafts.set(bot, value);
          redraw((count) => count + 1);
        },
      ];
    },
  };
});

vi.mock("../../ui/index.ts", async (original) => {
  const ui = await original<typeof import("../../ui/index.ts")>();
  return { ...ui, toast: Object.assign(vi.fn(), ui.toast, { error: fake.toast }) };
});

const nova: FirstBot = { name: "Nova", avatar: { seed: 5, tone: 5 } };
const ready: ModelReadiness = { state: "ready", fix: null, checkedAt: 1 };
const noModel: ModelReadiness = {
  state: "no_model",
  fix: { kind: "open_model_settings" },
  checkedAt: 1,
};

function view(onBot: (bot: BotSummary) => void = () => undefined) {
  const store = createModalStackStore();
  const ui = () => (
    <ModalStackProvider store={store}>
      <FirstBotPage environmentId="env-1" onBot={onBot} />
    </ModalStackProvider>
  );
  const result = renderView(ui());
  return { redraw: () => result.rerender(ui()) };
}

const field = () => screen.getByRole("textbox", { name: "Message Nova" });

beforeEach(() => {
  fake.bots = [];
  fake.firstBot = { ...nova, modelReadiness: ready };
  fake.offline = false;
  fake.pending = false;
  fake.unavailable = [];
  fake.local = false;
  fake.drafts.clear();
  for (const mock of [fake.send, fake.overviewAsked, fake.toast, fake.openSettings])
    mock.mockReset();
});

test("shows the Bot that the computer announces, and asks the computer for nothing else", () => {
  view();
  expect(screen.getByRole("heading", { name: "What should Nova do?" })).toBeVisible();
  expect(fake.send).not.toHaveBeenCalled();
  expect(fake.overviewAsked).not.toHaveBeenCalled();
});

test("a message that did not arrive comes back to the field with the reason", async () => {
  fake.send.mockRejectedValue(new Error("lost"));
  view();
  fireEvent.change(field(), { target: { value: "Watch the build" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(fake.send).toHaveBeenCalledExactlyOnceWith("Watch the build");
  await waitFor(() =>
    expect(fake.toast).toHaveBeenCalledExactlyOnceWith(
      "Not sent. Mac mini did not answer. Try again.",
    ),
  );
  expect(field()).toHaveValue("Watch the build");
});

test("without a model it says what is missing and keeps what is written", () => {
  fake.firstBot = { ...nova, modelReadiness: noModel };
  view();
  expect(screen.getByText("Nova needs a model")).toBeVisible();
  expect(screen.getByRole("button", { name: "Choose a model" })).toBeEnabled();
  fireEvent.change(field(), { target: { value: "Watch the build" } });
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  expect(field()).toHaveValue("Watch the build");
});

test("a Bot made on another device takes over, together with the unsent words", () => {
  const onBot = vi.fn();
  const page = view(onBot);
  fireEvent.change(field(), { target: { value: "Watch the build" } });
  const made = { id: "bot-1", environmentId: "env-1", name: "Nova", createdAt: 1 };
  fake.bots = [made];
  fake.firstBot = undefined;
  act(() => page.redraw());
  expect(onBot).toHaveBeenCalledExactlyOnceWith(made);
  expect(fake.drafts.get("bot-1")).toBe("Watch the build");
  expect(fake.drafts.get("first")).toBe("");
});

test("a computer that announces no Bot has to be updated", () => {
  fake.firstBot = undefined;
  view();
  expect(screen.getByText("Update Sigo on Mac mini to use them.")).toBeVisible();
});

test("Bots that keep failing say so, and trying again asks that computer", () => {
  const retry = vi.fn();
  fake.firstBot = undefined;
  fake.unavailable = [
    { environmentId: "env-1", computerName: "Mac mini", problem: "failing", retry },
  ];
  view();
  const page = screen.getByRole("region", { name: "Bots unavailable" });
  expect(page).toHaveTextContent("Your terminals are not affected.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledOnce();
});

test("Bots that need a fix say where to make it, and on that computer lead to Settings", () => {
  fake.firstBot = undefined;
  fake.unavailable = [
    { environmentId: "env-1", computerName: "Mac mini", problem: "needsFix", retry: vi.fn() },
  ];
  const page = view();
  expect(screen.getByText("Run sigo doctor on Mac mini to fix it.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();

  fake.local = true;
  page.redraw();
  expect(screen.getByText("Your terminals are not affected.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));
  expect(fake.openSettings).toHaveBeenCalledOnce();
});
