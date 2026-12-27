import { createTestQueryClient } from "@sigo/state/testing";
import type { InboxEntry } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  calls: [] as string[],
  answers: {} as Record<string, object>,
  alert: vi.fn(),
  announce: vi.fn(),
}));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: fake.announce },
  Alert: { alert: fake.alert },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "operation" }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone" }),
}));
vi.mock("../inbox/use-now.ts", () => ({ useNow: () => 1000 }));
vi.mock("../bots/mobile-bot-target.ts", async () => {
  const { createFakeRpcClient } = await import("@sigo/daemon-protocol/testing");
  const rpc = createFakeRpcClient(({ method }) => {
    fake.calls.push(method);
    return fake.answers[method] ?? {};
  });
  return { mobileBotTarget: () => ({ environmentKey: "https://sigo.test/env", rpc }) };
});
vi.mock("../ui/index.ts", async () => ({
  LendSheet: "LendSheet",
  Sheet: "Sheet",
  useSheetWith: (await import("../ui/infra/sheet/useSheet.ts")).useSheetWith,
}));

import { mobileBotTarget } from "../bots/mobile-bot-target.ts";
import { accountInboxesStore } from "../inbox/account-inboxes-store.ts";
import { useLoanAction } from "./lending-context.ts";
import { LendingHost, LendTerminal } from "./lending-host.tsx";

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };
const terminal = { reference, title: "SIGO-13 wrap-up" };
const entry = { reference, title: terminal.title, agent: "claude-code" } as InboxEntry;
const loan = {
  botId: "b1",
  botName: "PR acceptance",
  avatar: { seed: 1, tone: 1 },
  answering: false,
} as const;

const called = () => fake.calls;

function Probe({ of }: { readonly of: InboxEntry }) {
  const action = useLoanAction(of);
  return action && createElement("Probe", { testID: "action", ...action });
}

function setup(online: boolean, of: InboxEntry = entry) {
  accountInboxesStore.setState(
    [{ computer: { id: "env", name: "MacBook Pro", online }, connected: online }] as never,
    true,
  );
  const root = createRoot();
  act(() =>
    root.render(
      <QueryClientProvider client={createTestQueryClient()}>
        <LendingHost
          service={new URL("https://sigo.test")}
          places={{ openTerminal: vi.fn(), newBot: vi.fn(), newTerminal: vi.fn() }}
        >
          <Probe of={of} />
        </LendingHost>
      </QueryClientProvider>,
    ),
  );
  return root.container.queryAll((node) => node.props.testID === "action")[0]?.props;
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.calls.length = 0;
  fake.answers = {};
});
afterEach(() => accountInboxesStore.setState([], true));

describe("lending from the phone", () => {
  it("offers to lend an agent, take back a lent one, and nothing for a plain shell", () => {
    expect(setup(true)?.label).toBe("Lend to a Bot…");
    expect(setup(true, { ...entry, loan })?.label).toBe("Take back");
    expect(setup(true, { ...entry, agent: null })).toBeUndefined();
  });

  it("lends only when the button of the sheet is pressed", async () => {
    accountInboxesStore.setState(
      [{ computer: { id: "env", name: "MacBook Pro", online: true }, connected: true }] as never,
      true,
    );
    fake.answers.CheckLendable = {
      bots: [
        { botId: "b1", name: "PR acceptance", avatar: { seed: 1, tone: 1 }, modelReady: true },
      ],
    };
    const root = createRoot();
    act(() =>
      root.render(
        <QueryClientProvider client={createTestQueryClient()}>
          <LendTerminal
            target={mobileBotTarget(new URL("https://sigo.test"), "env")}
            terminal={terminal}
            onLent={vi.fn()}
            onStep={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
    const sheet = () => root.container.queryAll((node) => node.type === "LendSheet")[0]?.props;
    await act(async () => vi.waitFor(() => expect(sheet()?.view.button.off).toBe(false)));
    expect(called()).toEqual(["CheckLendable"]);
    await act(async () => sheet()?.onLend());
    expect(called()).toEqual(["CheckLendable", "LendTerminal"]);
  });

  it("takes back at once, without a question", async () => {
    const action = setup(true, { ...entry, loan });
    await act(async () => action?.run());
    await vi.waitFor(() => expect(called()).toEqual(["TakeBackTerminal"]));
    expect(fake.alert).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(fake.announce).toHaveBeenCalledWith(
        "You took back SIGO-13 wrap-up. PR acceptance no longer types there.",
      ),
    );
  });

  it("says when a terminal can be taken back while the computer is offline", async () => {
    const action = setup(false, { ...entry, loan });
    await act(async () => action?.run());
    expect(called()).toEqual([]);
    expect(fake.alert).toHaveBeenCalledWith(
      "Computer offline",
      "You can take back SIGO-13 wrap-up when MacBook Pro is back.",
    );
  });
});
