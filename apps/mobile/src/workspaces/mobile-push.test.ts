import { createTestQueryClient } from "@sigo/state/testing";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { expect, it, vi } from "vitest";

import { initialMobileNavigation, topMobileDetail } from "../mobile-navigation.ts";
import { openMobilePush } from "./mobile-push.ts";
vi.mock("../environment/relay.ts", () => ({ prewarmMobileNotification: vi.fn() }));
it("passes a Routine push to its Bot with the exact Routine and turn", () => {
  const service = new URL("https://relay.example");
  let nav = initialMobileNavigation(undefined);
  openMobilePush(
    {
      service,
      bot: {
        botId: "iris",
        environmentId: "studio",
        botName: "Iris",
        category: "delivery",
        cardId: "routine:daily:turn",
        cardVersion: 0,
      },
    },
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
