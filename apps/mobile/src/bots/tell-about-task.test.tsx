import type { OwnerConversation } from "@sigo/bots/headless";
import { act as settle } from "react";
import { expect, it, vi } from "vitest";

import { render, textOf } from "../test/chat-harness.ts";
import { noLocalTasks } from "../test/no-local-tasks.ts";
import { SheetPresenceProvider } from "../ui/infra/sheet-presence/SheetPresenceProvider.tsx";
import { TellAboutTask } from "./tell-about-task.tsx";

vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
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

/** A message about the Task that the computer has and whose model is at its limit. */
function heldByComputer() {
  const act = vi.fn(async () => "done");
  const said = {
    content: {
      activeTurn: null,
      items: [
        {
          kind: "user_message",
          id: "item_1",
          botId: "iris",
          conversationId: "task_talk",
          seq: 1,
          createdAt: 1,
          turnId: "turn_1",
          text: "Use the old port",
          source: { kind: "trusted_device" },
        },
      ],
    },
    outgoing: {
      messages: [],
      deliveryOf: vi.fn(),
      waiting: {
        list: [
          { id: "item_1", text: "Use the old port", for: { kind: "limit", codingPlan: "codex" } },
        ],
        hold: act,
        release: vi.fn(),
        change: act,
        cancel: act,
        restore: act,
        settle: vi.fn(),
        confirm: act,
      },
    },
    stop: { mutate: vi.fn(), isPending: false },
  } as unknown as OwnerConversation;
  return { said, cancel: act };
}

it("says what a message waits for that the computer holds", () => {
  const { said } = heldByComputer();
  const root = render(
    <SheetPresenceProvider>
      <TellAboutTask
        target={noLocalTasks().target}
        botId="iris"
        botName="Iris"
        computerName="Studio"
        offline={false}
        said={said}
      />
    </SheetPresenceProvider>,
  );
  const words = textOf(root.container);
  expect(words).toContain("Use the old port");
  expect(words).toContain("Codex");
  settle(() => root.unmount());
});
