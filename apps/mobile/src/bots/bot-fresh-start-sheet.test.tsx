import type { FreshStart } from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { freshStart, sampleBot } from "../test/bot-chat.tsx";
import { byTestID, press, render, shows, textOf } from "../test/chat-harness.ts";
import { BotFreshStartContent } from "./bot-fresh-start-sheet.tsx";
import { BotHomeSettings } from "./bot-home-settings.tsx";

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
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => ({
    id: "env-mac",
    rpc: createFakeRpcClient(() => new Promise(() => undefined)),
  }),
}));
vi.mock("./use-discovery-refresh.ts", () => ({ useRefetchOnReadinessPush: () => undefined }));
vi.mock("./connectors/connectors-sheet.tsx", () => ({ ConnectorsRow: "ConnectorsRow" }));
vi.mock("./chat-apps-page.tsx", () => ({ ChatAppsRow: "ChatAppsRow" }));

function ask(state: Partial<FreshStart>) {
  const content = (next: Partial<FreshStart>) => (
    <BotFreshStartContent botName="Iris" freshStart={{ ...freshStart, ...next }} onDone={vi.fn()} />
  );
  const root = render(content(state));
  return {
    root,
    update: (next: Partial<FreshStart>) => act(() => root.render(content(next))),
    confirm: () => byTestID(root, "bot-fresh-start-confirm").props,
    problem: () => textOf(byTestID(root, "bot-fresh-start-problem")),
  };
}

describe("Start fresh in the Settings of a Bot (IOSBotChat fresh)", () => {
  it("asks first, without the reason why the last try did not work", async () => {
    const reset = vi.fn();
    const start = vi.fn<FreshStart["start"]>();
    const onFreshStarted = vi.fn();
    const root = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <BotHomeSettings
          place={{
            service: new URL("https://relay.example"),
            environmentId: "env-mac",
            computerName: "Studio",
            online: true,
          }}
          bot={sampleBot()}
          documents={[]}
          outsideConversations={[]}
          onTryAgain={vi.fn()}
          modelReadiness={undefined}
          freshStart={{ ...freshStart, reset, start }}
          onFreshStarted={onFreshStarted}
          onTogglePause={async () => undefined}
          onDeleteBot={async () => undefined}
          onOpen={vi.fn()}
        />
      </QueryClientProvider>,
    );
    act(() => byTestID(root, "bot-fresh-start-button").props.onPress());
    expect(reset).toHaveBeenCalledOnce();
    expect(sheet.present).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    expect(textOf(byTestID(root, "bot-fresh-start-text"))).toContain(
      "Iris forgets this conversation for good",
    );

    await press(root, "Start fresh");
    expect(onFreshStarted).not.toHaveBeenCalled();
    act(() => start.mock.lastCall?.[0]());
    expect(sheet.cancel).toHaveBeenCalledOnce();
    expect(onFreshStarted).toHaveBeenCalledOnce();
  });

  it.each([
    ["answering", "Iris is still answering. Wait until it is done, or stop it."],
    ["deciding", "Iris is waiting for your decision. Approve or decline its request first."],
    ["offline", "The computer that runs Iris is not connected. Start fresh when it is back."],
  ] as const)("waits while %s, and goes on by itself", (problem, text) => {
    const { root, confirm, problem: said, update } = ask({ waiting: true, problem });
    expect(said()).toBe(text);
    expect(confirm().disabled).toBe(true);
    update({});
    expect(shows(root, "bot-fresh-start-problem")).toBe(false);
    expect(confirm().disabled).toBe(false);
  });

  it.each([
    ["outdated", "Update Sigo on the computer that runs Iris first, then try again."],
    [
      "unconfirmed",
      "The computer that runs Iris did not confirm it. Check the connection and try again.",
    ],
  ] as const)("can be tried again after a try that ended %s", async (problem, text) => {
    const start = vi.fn();
    const { root, problem: said } = ask({ problem, start });
    expect(said()).toBe(text);
    await press(root, "Try again");
    expect(start).toHaveBeenCalledOnce();
  });

  it("cannot be started twice", () => {
    expect(ask({ pending: true }).confirm().disabled).toBe(true);
  });
});
