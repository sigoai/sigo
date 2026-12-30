import type { BotPushTarget } from "@sigo/notifications/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { expect, it, vi } from "vitest";

import {
  initialMobileNavigation,
  openMobileExplainer,
  popMobileNavigation,
  topMobileDetail,
} from "../mobile-navigation.ts";
import { openMobilePush } from "./mobile-push.ts";
vi.mock("../environment/relay.ts", () => ({ prewarmMobileNotification: vi.fn() }));
const service = new URL("https://relay.example");
const bot: BotPushTarget = {
  botId: "iris",
  environmentId: "studio",
  botName: "Iris",
  category: "question",
  cardId: "card-1",
  cardVersion: 1,
};

function tap(target: Partial<BotPushTarget>, nav = initialMobileNavigation(undefined)) {
  openMobilePush(
    { service, bot: { ...bot, ...target } },
    {
      service,
      accountCache: createTestQueryClient(),
      chooseService: vi.fn(),
      goToInbox: vi.fn(),
      dismissDetailOverlays: vi.fn(),
      openWorkspaceJoin: vi.fn(),
      setVerification: vi.fn(),
      setNav(update) {
        nav = update(nav);
      },
    },
  );
  return nav;
}

it("passes a Routine push to its Bot with the exact Routine and turn", () => {
  const nav = tap({ category: "delivery", cardId: "routine:daily:turn", cardVersion: 0 });
  expect(topMobileDetail(nav)).toMatchObject({
    kind: "bot",
    ref: { botId: "iris", environmentId: "studio" },
    decision: "routine:daily:turn",
  });
});

it("opens the Side conversation that a push names, over the page the person was on", () => {
  const before = openMobileExplainer(initialMobileNavigation(undefined));
  const nav = tap({ conversationId: "side_refunds" }, before);
  expect(topMobileDetail(nav)).toMatchObject({
    kind: "bot-conversation",
    ref: { botId: "iris", environmentId: "studio" },
    conversation: "side_refunds",
    decision: "card-1",
    name: "Iris",
  });
  expect(popMobileNavigation(nav)).toEqual(before);
});
