import { expect, test } from "nsh/test";

import { type HandoffActions, handoffRoute, restoreView } from "./UpdateHandoff.tsx";

function recorder() {
  const ran: string[] = [];
  const record = (entry: string) => {
    ran.push(entry);
    return Promise.resolve();
  };
  const actions: HandoffActions = {
    selectTab: (tabId) => record(`tab:${tabId}`),
    showHome: () => record("home"),
    openPage: (route) => record(`page:${route}`),
  };
  return { ran, actions };
}

test("the route names the page, Home, or the panes that a Peek covers", () => {
  const activeRoute = "/computers/env-1/bots/bot-1";
  expect(handoffRoute({ presentation: { kind: "page" }, activeRoute })).toBe(activeRoute);
  expect(handoffRoute({ presentation: { kind: "home" }, activeRoute })).toBe("/home");
  expect(handoffRoute({ presentation: { kind: "workbench" }, activeRoute })).toBe(
    "/computers/local",
  );
  expect(handoffRoute({ presentation: { kind: "peek" }, activeRoute })).toBe("/computers/local");
});

test("a restart selects the Tab first and then opens the page over it", async () => {
  const { ran, actions } = recorder();
  const receipt = { route: "/computers/env-1/bots/bot-1", activeTab: "tab-2" };
  await restoreView(receipt, "tab-1", () => true, actions);
  expect(ran).toEqual(["tab:tab-2", "page:/computers/env-1/bots/bot-1"]);
});

test("Home comes back, and an active Tab is not selected again", async () => {
  const { ran, actions } = recorder();
  await restoreView({ route: "/home", activeTab: "tab-1" }, "tab-1", () => true, actions);
  expect(ran).toEqual(["home"]);
});

test("without a core only the page comes back", async () => {
  const { ran, actions } = recorder();
  await restoreView({ route: "/home", activeTab: "tab-2" }, "", () => true, actions);
  expect(ran).toEqual(["home"]);
});

test("a user who already went somewhere else stays there", async () => {
  const { ran, actions } = recorder();
  await restoreView({ route: "/home", activeTab: "tab-2" }, "tab-1", () => false, actions);
  expect(ran).toEqual([]);
});
