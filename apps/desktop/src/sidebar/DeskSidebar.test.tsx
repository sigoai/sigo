import { expect, open, test } from "nsh/test";

const openSidebar = async () => {
  const app = await open("./DeskSidebar.fixture.tsx", {
    platform: "macos",
    width: 264,
    height: 900,
  });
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

test("sidebar rendered: a new Space opens the folded computer it is made on", async () => {
  const app = await openSidebar();
  const space = "id:sidebar-row-space:local:space-1";
  await app.press("id:sidebar-row-computer:local");
  await app.waitUntil(() => !app.shows(space));
  await app.press("id:sidebar-add-computer:local");
  await app.waitFor(space);
  expect(app.shows("label:Last action: createSpace local")).toBe(true);
});

test("sidebar rendered: a device that waits has the red dot on the account", async () => {
  const app = await openSidebar();
  expect(app.shows("id:sidebar-account-notice")).toBe(false);
  await app.press("id:fixture-device");
  await app.waitFor("id:sidebar-account-notice");
  expect(app.shows("label:A device waits for approval")).toBe(true);
});

const lastAction = (what: string) => `label:Last action: ${what}`;

test("sidebar rendered: a Space takes another icon at once, and the popover stays open", async () => {
  const app = await openSidebar();
  await app.rightClick("id:sidebar-row-space:local:space-1");
  await app.chooseMenuItem("Icon…");
  await app.waitFor("id:space-icon-picker");
  expect(app.shows("label:Icon of sigo")).toBe(true);

  await app.press("label:Teal");
  await app.press("label:Ring");
  expect(app.accessibility("label:Teal")?.checked).toBe("true");
  expect(app.accessibility("label:Ring")?.checked).toBe("true");
  // It is kept on this Mac.
  expect(app.storage()["sigo.space-icons"]).toContain("label-teal");
  expect(app.shows("id:space-icon-picker")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:space-icon-picker"));
});

test("sidebar rendered: a Space closes without a question", async () => {
  const app = await openSidebar();
  await app.rightClick("id:sidebar-row-space:local:space-1");
  await app.chooseMenuItem("Close Space");
  await app.waitFor(lastAction("closeSpace space-1"));
  expect(app.shows("id:question")).toBe(false);
});

test("sidebar rendered: an agent is named in place and deleted after one question", async () => {
  const app = await openSidebar();
  await app.rightClick(agent("audit"));
  await app.chooseMenuItem("Rename");
  await app.waitFor("id:sidebar-rename-input");
  await app.type("id:sidebar-rename-input", "Shortcuts");
  await app.keyboard.press("enter");
  await app.waitFor(lastAction("renameAgent audit Shortcuts"));

  await app.rightClick(agent("audit"));
  await app.chooseMenuItem("Delete…");
  await app.waitFor("Delete Audit terminal shortcuts?");
  await app.press("id:question-cancel");
  await app.waitUntil(() => !app.shows("id:question"));
  expect(app.shows(lastAction("deleteAgents audit"))).toBe(false);

  // It says when it did not work, and the same button tries again.
  await app.rightClick(agent("audit"));
  await app.chooseMenuItem("Delete…");
  await app.press("id:question-confirm");
  await app.waitFor("1 of 2 still run. Check the computer and try again.");
  await app.press("id:question-confirm");
  await app.waitUntil(() => !app.shows("id:question"));
  expect(app.shows(lastAction("deleteAgents audit"))).toBe(true);
});

test("sidebar rendered: Done is read and deleted from its head", async () => {
  const app = await openSidebar();
  await app.rightClick("id:sidebar-fold-group:done");
  await app.chooseMenuItem("Mark all as read");
  await app.waitFor(lastAction("markAgent core audit read"));
  await app.rightClick("id:sidebar-fold-group:needs");
  expect(app.menu()).toBe(null);
});

test("sidebar rendered: a click on a machine out of reach opens what can be done", async () => {
  const app = await openSidebar();
  const row = "id:sidebar-row-machine:local:build-box";
  await app.press(row);
  expect(app.menu()?.map((item) => item.label)).toEqual([
    "Reconnect",
    "New Space",
    "Remove…",
    "ssh could not reach it. Offline 2 min",
  ]);
  await app.chooseMenuItem("Reconnect");
  await app.waitFor("Connecting…");
  await app.press("id:fixture-device");
  await app.waitUntil(() => !app.shows("Connecting…"));

  await app.rightClick(row);
  await app.chooseMenuItem("Remove…");
  await app.waitFor("Remove build-box?");
  await app.press("id:question-confirm");
  await app.waitFor(lastAction("removeMachine build-box"));
});

test("sidebar rendered: removing a worktree says what is lost first", async () => {
  const app = await openSidebar();
  await app.rightClick("id:sidebar-row-space:local:fix/safari-pay");
  await app.chooseMenuItem("Remove worktree…");
  await app.waitFor("Remove fix/safari-pay?");
  expect(
    app.shows(
      "This deletes the folder pay, 3 files with changes that are not committed and 1 terminal, and the branch fix/safari-pay stays.",
    ),
  ).toBe(true);
  await app.press("id:question-confirm");
  await app.waitFor(lastAction("removeWorktree fix/safari-pay true"));
});

test("sidebar rendered: a Space of another computer opens before it closes or gets a name", async () => {
  const app = await openSidebar();
  await app.press("id:sidebar-row-computer:tokyo");
  await app.rightClick("id:sidebar-row-space:tokyo:service-api");
  await app.chooseMenuItem("Close Space");
  await app.waitFor(lastAction("openSpace service-api, closeSpace service-api"));

  // Its agents are named there: a layout is edited while it is in front.
  await app.rightClick("id:sidebar-row-agent:core:metrics");
  expect(app.menu()?.map((item) => item.label)).not.toContain("Rename");
});
