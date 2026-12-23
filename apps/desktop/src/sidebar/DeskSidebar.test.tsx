import { expect, open, test } from "nsh/test";

const openSidebar = async () => {
  const app = await open("./DeskSidebar.fixture.tsx", { width: 264, height: 900 });
  await app.waitFor("id:sidebar-agents");
  return app;
};
const agent = (terminalId: string) => `id:sidebar-row-agent:core:${terminalId}`;

test("sidebar rendered: groups fold, keep folded, and show the tail", async () => {
  const app = await openSidebar();
  expect(app.shows(agent("slow"))).toBe(true);
  expect(app.shows("id:sidebar-tail-computer:tokyo")).toBe(true);
  expect(app.shows(agent("dev"))).toBe(false);

  await app.press("id:sidebar-fold-group:needs");
  await app.waitFor("id:sidebar-tail-group:needs");
  expect(app.shows(agent("slow"))).toBe(false);
  expect(app.shows("label:Needs you, 3, 3 need you")).toBe(true);

  await app.press("id:sidebar-row-computer:tokyo");
  await app.waitFor("id:sidebar-row-space:tokyo:service-api");
  expect(app.shows("id:sidebar-tail-computer:tokyo")).toBe(false);
});

test("sidebar rendered: the order changes to Spaces and back", async () => {
  const app = await openSidebar();
  expect(app.shows("id:sidebar-agents-need")).toBe(false);
  await app.press("id:sidebar-agents-sort");
  await app.waitFor("id:sidebar-group:space:local:space-1");
  expect(app.shows("id:sidebar-agents-need")).toBe(true);
  expect(app.shows("label:Sorted by Space")).toBe(true);
  await app.press("id:sidebar-agents-sort");
  await app.waitFor("id:sidebar-group:needs");
});

test("sidebar rendered: a click opens the agent and shows its helpers", async () => {
  const app = await openSidebar();
  expect(app.shows(agent("e2e"))).toBe(false);
  await app.press(agent("review"));
  await app.waitFor(agent("e2e"));
  expect(app.shows("label:Last action: openAgent core review")).toBe(true);
  await app.press("id:sidebar-row-space:local:edgex-web");
  await app.waitFor("label:Last action: openSpace edgex-web");
  await app.press("id:sidebar-add-computer:mini");
  await app.waitFor("label:Last action: createSpace mini");
});

test("sidebar rendered: a device that waits has the red dot on the account", async () => {
  const app = await openSidebar();
  expect(app.shows("id:sidebar-account-notice")).toBe(false);
  await app.press("id:fixture-device");
  await app.waitFor("id:sidebar-account-notice");
  expect(app.shows("label:A device waits for approval")).toBe(true);
});
