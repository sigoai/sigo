import type { CreateBotRequest } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { byTestID, press, render, shows, textOf } from "../test/chat-harness.ts";
import { NewBotModal } from "./new-bot-sheet.tsx";

vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", async () =>
  (await import("../test/bot-chat.tsx")).safeAreaMock(),
);
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));
vi.mock("../ui/index.ts", async () => (await import("../test/bot-chat.tsx")).uiMock());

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

function open(first: Partial<Parameters<typeof NewBotModal>[0]>) {
  const onClose = vi.fn();
  const onCreate = vi.fn<(environmentId: string, request: CreateBotRequest) => Promise<void>>(
    async () => undefined,
  );
  const modal = (props: typeof first) => (
    <NewBotModal
      visible
      computers={[{ id: "local-1", name: "MacBook Pro", online: true }]}
      existingCount={0}
      onClose={onClose}
      onCreate={onCreate}
      {...first}
      {...props}
    />
  );
  const root = render(modal({}));
  return {
    root,
    onClose,
    onCreate,
    show: (props: typeof first) => act(() => root.render(modal(props))),
    get: (id: string) => byTestID(root, id).props,
    note: (id: string) => textOf(byTestID(root, id)),
  };
}

describe("NewBotModal (DeskBotNew)", () => {
  it("locks the cloud computer on Free, and offers Pro only where it can be bought", async () => {
    const onUpgrade = vi.fn();
    const { root, onClose, get, note, show } = open({ cloudUsage: usage({}), onUpgrade });
    expect(get("new-bot-runtime-local").accessibilityState).toMatchObject({ checked: true });
    expect(note("new-bot-runtime-local-note")).toContain("MacBook Pro online");
    expect(get("new-bot-runtime-cloud")).toMatchObject({
      disabled: true,
      accessibilityState: { checked: false, disabled: true },
    });
    expect(note("new-bot-runtime-cloud-note")).toContain("Not on Free");
    await press(root, "Upgrade to Pro");
    expect(onClose).toHaveBeenCalledOnce();
    expect(onUpgrade).toHaveBeenCalledOnce();

    // Without a purchase channel the lock keeps its reason.
    show({ cloudUsage: undefined, onUpgrade: undefined });
    expect(shows(root, "new-bot-upgrade-link")).toBe(false);
    expect(note("new-bot-runtime-cloud-note")).toContain("Not on Free");
  });

  it("starts a cloud computer for the first Bot on it while no own computer is online", async () => {
    const onProvisionCloud = vi.fn(async () => "cloud-auto-1");
    const { root, onClose, onCreate, get, note } = open({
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
    expect(get("new-bot-runtime-cloud").accessibilityState).toMatchObject({
      checked: true,
      disabled: false,
    });
    expect(note("new-bot-runtime-local-note")).toContain("MacBook Pro offline");
    expect(note("new-bot-runtime-cloud-note")).toContain("Pro · 48 min left today");
    await press(root, "Create");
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
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("says how much cloud time is left, and offers the next plan once it is used up", () => {
    const { get, note, show } = open({
      cloudUsage: usage({
        plan: "max",
        limitSeconds: 14_400,
        usedSeconds: 3_600,
        remainingSeconds: 10_800,
        exhausted: false,
      }),
    });
    expect(note("new-bot-runtime-cloud-note")).toContain("Max \u00b7 3 hours left today");
    expect(get("new-bot-runtime-cloud").disabled).toBe(false);

    show({
      cloudUsage: usage({ plan: "pro", limitSeconds: 3_600, usedSeconds: 3_600 }),
      onUpgrade: vi.fn(),
    });
    expect(note("new-bot-runtime-cloud-note")).toContain("Today's cloud time used up");
    expect(get("new-bot-runtime-cloud").disabled).toBe(true);
    expect(get("new-bot-runtime-local").accessibilityState).toMatchObject({ checked: true });
    expect(get("new-bot-upgrade-link").accessibilityLabel).toBe("Upgrade to Max");
  });

  it("creates it on the computer that is online, needs a name, and is empty when it opens again", async () => {
    const computers = [
      { id: "local-1", name: "MacBook Pro", online: false },
      { id: "local-2", name: "Mac Studio", online: true },
    ];
    const { root, onCreate, get, note, show } = open({ computers });
    expect(note("new-bot-runtime-local-note")).toContain("Mac Studio online");
    act(() => get("new-bot-name-input").onChangeText("   "));
    expect(get("new-bot-submit").disabled).toBe(true);
    act(() => get("new-bot-name-input").onChangeText("Atlas"));
    await press(root, "Create");
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(
      "local-2",
      expect.objectContaining({ name: "Atlas", runtime: "local" }),
    );
    show({ visible: false });
    show({ visible: true });
    expect(get("new-bot-name-input").value).toBe("Nova");
  });

  it("stays open and says so when the Bot was not created", async () => {
    const { root, onClose } = open({
      onCreate: async () => {
        throw new Error("Offline");
      },
    });
    await press(root, "Create");
    expect(textOf(byTestID(root, "new-bot-error"))).toContain("Could not create Bot right now.");
    expect(onClose).not.toHaveBeenCalled();
  });
});
