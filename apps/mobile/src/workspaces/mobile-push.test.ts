import { openInboxFromPush } from "@sigo/notifications/client";
import type { BotPushTarget } from "@sigo/notifications/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { expect, it, vi } from "vitest";

import {
  initialMobileNavigation,
  openMobileExplainer,
  popMobileNavigation,
  topMobileDetail,
} from "../mobile-navigation.ts";
import { openMobilePush } from "./mobile-push.ts";
vi.mock("../environment/relay.ts", () => ({
  prewarmMobileNotification: vi.fn(),
  relayConnectionFor: () => ({ rpc: "rpc" }),
}));
vi.mock("@sigo/notifications/client", () => ({ openInboxFromPush: vi.fn() }));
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

const terminal = { environmentId: "env", coreId: "core", terminalId: "t1" };
const request = { reference: terminal, createdAt: 1, turn: 1, blockedAt: 2 };
const target = { deliveryId: crypto.randomUUID() };

function tapTerminal(push: Partial<Parameters<typeof openMobilePush>[0]>) {
  let nav = initialMobileNavigation(undefined);
  const deps = {
    service,
    accountCache: createTestQueryClient(),
    chooseService: vi.fn(),
    goToInbox: vi.fn(),
    dismissDetailOverlays: vi.fn(),
    openWorkspaceJoin: vi.fn(),
    setVerification: vi.fn(),
    setNav(update: (current: typeof nav) => typeof nav) {
      nav = update(nav);
    },
  };
  openMobilePush({ service, environmentId: "env", target, title: "Fix the test", ...push }, deps);
  return { nav, ...deps };
}

it("opens the terminal of a notification at once, also when its computer does not answer", async () => {
  vi.mocked(openInboxFromPush).mockRejectedValueOnce(new Error("offline"));
  const { nav, goToInbox, setVerification, dismissDetailOverlays } = tapTerminal({ terminal });
  expect(topMobileDetail(nav)).toMatchObject({
    kind: "terminal",
    link: { environmentId: "env", reference: terminal },
    title: "Fix the test",
  });
  expect(dismissDetailOverlays).toHaveBeenCalledOnce();
  expect(goToInbox).not.toHaveBeenCalled();
  expect(setVerification).not.toHaveBeenCalled();
  // The computer still learns that it was read.
  expect(openInboxFromPush).toHaveBeenCalledExactlyOnceWith("rpc", target);
  await Promise.resolve();
});

it("asks the computer when an older one does not name the terminal, and to answer in the list", () => {
  for (const push of [{}, { terminal, reply: request }]) {
    const { nav, goToInbox, setVerification } = tapTerminal(push);
    expect(topMobileDetail(nav)).toBeUndefined();
    expect(goToInbox).toHaveBeenCalledOnce();
    expect(setVerification).toHaveBeenCalledOnce();
  }
});

it("passes a Routine push to its Bot with the exact Routine and turn", () => {
  const nav = tap({ category: "delivery", cardId: "routine:daily:turn", cardVersion: 0 });
  expect(topMobileDetail(nav)).toMatchObject({
    kind: "bot",
    ref: { botId: "iris", environmentId: "studio" },
    decision: "routine:daily:turn",
  });
});

it("switches Service and refreshes Needs you for a bundle of assignments", () => {
  const service = new URL("https://sigo.example");
  const accountCache = createTestQueryClient();
  const key = workspacesQueryKeys.inbox(service.origin);
  accountCache.setQueryData(key, { items: [] });
  const chooseService = vi.fn(() => true);
  const goToInbox = vi.fn();
  openMobilePush(
    {
      service,
      task: {
        service: service.origin,
        workspaceId: "pay",
        taskId: null,
        commentId: null,
        reason: "assignment",
        title: "Mei gave you 12 Tasks",
        message: "Open Needs you in PAY.",
      },
    },
    {
      service: new URL("https://other.example"),
      accountCache,
      chooseService,
      goToInbox,
      dismissDetailOverlays: vi.fn(),
      openWorkspaceJoin: vi.fn(),
      setVerification: vi.fn(),
      setNav: vi.fn(),
    },
  );
  expect(chooseService).toHaveBeenCalledWith(service);
  expect(goToInbox).toHaveBeenCalledOnce();
  expect(accountCache.getQueryState(key)?.isInvalidated).toBe(true);
  accountCache.clear();
});

it("opens the join page for an invitation and Inbox for a transfer", () => {
  const service = new URL("https://service.example");
  const deps = {
    service,
    accountCache: createTestQueryClient(),
    chooseService: vi.fn(),
    goToInbox: vi.fn(),
    dismissDetailOverlays: vi.fn(),
    openWorkspaceJoin: vi.fn(),
    setVerification: vi.fn(),
    setNav: vi.fn(),
  };
  const target = { service: service.origin, workspaceId: "pay", workspaceName: "Payments" };
  openMobilePush(
    { service, workspace: { ...target, kind: "workspace_invitation", invitationId: "invitation" } },
    deps,
  );
  expect(deps.openWorkspaceJoin).toHaveBeenCalledWith(
    {
      kind: "invitationId",
      invitationId: "invitation",
      workspaceId: "pay",
      workspaceName: "Payments",
    },
    service,
  );
  expect(deps.goToInbox).not.toHaveBeenCalled();
  openMobilePush(
    { service, workspace: { ...target, kind: "workspace_transfer", transferId: "transfer" } },
    deps,
  );
  expect(deps.goToInbox).toHaveBeenCalledOnce();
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
