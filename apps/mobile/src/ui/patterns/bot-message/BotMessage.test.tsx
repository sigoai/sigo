import type { MessageAction } from "@sigo/bots/contract";
import { expect, it, vi } from "vitest";

import { render } from "../../../test/chat-harness.ts";
import { BotMessage } from "./BotMessage.tsx";

vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("react-native", async () => (await import("../../../test/bot-chat.tsx")).reactNativeMock());
vi.mock("react-native-reanimated", async () =>
  (await import("../../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("../action-menu/ActionMenu.tsx", () => ({ ActionMenu: "ActionMenu" }));

it.each<[readonly MessageAction[], readonly string[]]>([
  [
    ["edit", "cancel"],
    ["edit", "copy", "cancel"],
  ],
  // The Bot worked on it already, so its words stay.
  [["cancel"], ["copy", "cancel"]],
])("the menu of a message that can take %j offers %j", (change, offered) => {
  const { container } = render(
    <BotMessage look={{ filled: false, change }} onAction={vi.fn()}>
      Hello
    </BotMessage>,
  );
  const [menu] = container.queryAll((node) => node.type === "ActionMenu");
  const actions = menu?.props["actions"] as readonly { readonly key: string }[];
  expect(actions.map(({ key }) => key)).toEqual(offered);
  // The list would close the keyboard for a tap that no view takes, and the menu would stay behind.
  const takes = menu?.parent?.props["onStartShouldSetResponder"] as (() => boolean) | undefined;
  expect(takes?.()).toBe(true);
});
