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
const agent = (terminalId: string) => `id:sidebar-row-agent:terminal:local:core:${terminalId}`;
/** Row key of a Space, on the core of the shared fixture. */
const space = (spaceId: string, environmentId = "local") =>
  `id:sidebar-row-space:${environmentId}:core-fixture:${spaceId}`;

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
  await app.waitFor(space("service-api", "tokyo"));
  expect(app.shows("id:sidebar-tail-computer:tokyo")).toBe(false);
});

test("sidebar rendered: the button of Agents groups them by State or by Space", async () => {
  const app = await openSidebar();
  const button = "id:sidebar-agents-group-by";
  expect(app.shows("id:sidebar-agents-need")).toBe(false);
  expect(app.accessibility(button)?.name).toBe("Group by: State");
  await app.press(button);
  expect(app.menu()?.map((item) => [item.label, item.checked])).toEqual([
    ["Group by", undefined],
    ["State", true],
    ["Space", false],
  ]);
  await app.chooseMenuItem("Space");
  await app.waitFor("id:sidebar-group:space:local:core-fixture:space-1");
  expect(app.shows("id:sidebar-agents-need")).toBe(true);
  expect(app.accessibility(button)?.name).toBe("Group by: Space");
  await app.press(button);
  await app.chooseMenuItem("State");
  await app.waitFor("id:sidebar-group:needs");
});

test("sidebar rendered: helpers show below their agent, whose button folds them without opening it", async () => {
  const app = await openSidebar();
  expect(app.shows(agent("e2e"))).toBe(true);
  const fold = "id:sidebar-fold-agent:terminal:local:core:review";
  await app.press(fold);
  await app.waitUntil(() => !app.shows(agent("e2e")));
  expect(app.shows("label:Last action: openTarget local:core:review")).toBe(false);
  await app.press(fold);
  await app.waitFor(agent("e2e"));
  await app.press(agent("review"));
  expect(app.shows("label:Last action: openTarget local:core:review")).toBe(true);
  await app.press(space("edgex-web"));
  await app.waitFor("label:Last action: openSpace local:core-fixture:edgex-web");
  await app.press("id:sidebar-add-computer:mini");
  await app.waitFor("label:Last action: createSpace mini");
});

test("sidebar rendered: a new Space opens the folded computer it is made on", async () => {
  const app = await openSidebar();
  await app.press("id:sidebar-row-computer:local");
  await app.waitUntil(() => !app.shows(space("space-1")));
  await app.press("id:sidebar-add-computer:local");
  await app.waitFor(space("space-1"));
  expect(app.shows("label:Last action: createSpace local")).toBe(true);
});

test("sidebar rendered: a device that waits has the red dot on Settings", async () => {
  const app = await openSidebar();
  expect(app.shows("id:sidebar-settings-notice")).toBe(false);
  await app.press("id:fixture-device");
  await app.waitFor("id:sidebar-settings-notice");
  expect(app.shows("label:A device waits for approval")).toBe(true);
  await app.press("id:sidebar-settings");
  await app.waitFor("label:Last action: openSettings devices");
});

test("sidebar rendered: Tasks has the red dot while somebody who mentioned you waits", async () => {
  const app = await openSidebar();
  expect(app.shows("id:sidebar-tasks-dot")).toBe(false);
  await app.press("id:fixture-mention");
  await app.waitFor("id:sidebar-tasks-dot");
  expect(app.shows("label:Tasks, someone waits for you")).toBe(true);
  await app.press("id:fixture-mention");
  await app.waitUntil(() => !app.shows("id:sidebar-tasks-dot"));
});

test("sidebar rendered: Tasks stays until the account is known to have no Workspace", async () => {
  const app = await openSidebar();
  await app.press("id:fixture-workspaces-none");
  await app.waitUntil(() => !app.shows("id:sidebar-tasks"));
  await app.press("id:fixture-workspaces-unread");
  await app.waitFor("id:sidebar-tasks");
  await app.press("id:sidebar-tasks");
  await app.waitFor("label:Last action: openPage workspaces /?workspaces=open Workspaces");
});

test("sidebar rendered: the foot has the person with a menu, then Tasks and Settings", async () => {
  const app = await openSidebar();
  expect(app.shows("id:sidebar-sign-in")).toBe(false);
  for (const [row, said] of [
    ["Add phone…", "openSettings add-phone"],
    ["Account", "openSettings account"],
    ["Sign out", "signOut"],
  ] as const) {
    await app.press("id:sidebar-account");
    await app.chooseMenuItem(row);
    await app.waitFor(`label:Last action: ${said}`);
  }
  await app.press("id:sidebar-tasks");
  await app.waitFor("label:Last action: openPage workspaces /?workspaces=ws-personal Workspaces");
  await app.press("id:sidebar-settings");
  await app.waitFor("label:Last action: openSettings undefined");
  const person = app.layout("id:sidebar-account");
  const tasks = app.layout("id:sidebar-tasks");
  const settings = app.layout("id:sidebar-settings");
  if (!person || !tasks || !settings) throw new Error("The foot is not laid out.");
  expect(person.x + person.width <= tasks.x && tasks.x < settings.x).toBe(true);
});

const lastAction = (what: string) => `label:Last action: ${what}`;

test("sidebar rendered: a Space takes another icon at once, and the popover stays open", async () => {
  const app = await openSidebar();
  await app.rightClick(space("space-1"));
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
  await app.rightClick(space("space-1"));
  await app.chooseMenuItem("Close Space");
  await app.waitFor(lastAction("closeSpace local:core-fixture:space-1"));
  expect(app.shows("id:question")).toBe(false);
});

test("sidebar rendered: an agent is named in place and deleted after one question", async () => {
  const app = await openSidebar();
  await app.rightClick(agent("audit"));
  await app.chooseMenuItem("Rename");
  await app.waitFor("id:sidebar-rename-input");
  await app.type("id:sidebar-rename-input", "Shortcuts");
  await app.keyboard.press("enter");
  await app.waitFor(lastAction("renameAgent local:core:audit Shortcuts"));

  await app.rightClick(agent("audit"));
  await app.chooseMenuItem("Delete…");
  await app.waitFor("Delete Audit terminal shortcuts?");
  await app.press("id:question-cancel");
  await app.waitUntil(() => !app.shows("id:question"));
  expect(app.shows(lastAction("deleteAgents local:core:audit"))).toBe(false);

  // It says when it did not work, and the same button tries again.
  await app.rightClick(agent("audit"));
  await app.chooseMenuItem("Delete…");
  await app.press("id:question-confirm");
  await app.waitFor("1 of 2 still run. Check the computer and try again.");
  await app.press("id:question-confirm");
  await app.waitUntil(() => !app.shows("id:question"));
  expect(app.shows(lastAction("deleteAgents local:core:audit"))).toBe(true);
});

test("sidebar rendered: Done is read and deleted from its head", async () => {
  const app = await openSidebar();
  await app.rightClick("id:sidebar-fold-group:done");
  await app.chooseMenuItem("Mark all as read");
  await app.waitFor(lastAction("markAgent local:core:audit read"));
  await app.rightClick("id:sidebar-fold-group:needs");
  expect(app.menu()).toBe(null);
});

test("sidebar rendered: a click on a machine out of reach opens what can be done", async () => {
  const app = await openSidebar();
  const row = "id:sidebar-row-machine:local:build-box";
  await app.press(row);
  expect(app.menu()?.map((item) => item.label)).toEqual([
    "Reconnect",
    "New Space (offline)",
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
  await app.rightClick(space("fix/safari-pay"));
  await app.chooseMenuItem("Remove worktree…");
  await app.waitFor("Remove fix/safari-pay?");
  expect(
    app.shows(
      "This deletes the folder pay, 3 files with changes that are not committed and 1 terminal, and the branch fix/safari-pay stays.",
    ),
  ).toBe(true);
  await app.press("id:question-confirm");
  await app.waitFor(lastAction("removeWorktree local:core-fixture:fix/safari-pay true"));
});

test("sidebar rendered: a Space and an agent of another computer are changed there", async () => {
  const app = await openSidebar();
  await app.press("id:sidebar-row-computer:tokyo");
  await app.rightClick(space("service-api", "tokyo"));
  await app.chooseMenuItem("Close Space");
  await app.waitFor(lastAction("closeSpace tokyo:core-fixture:service-api"));

  // Its agents get their names without a change of the window.
  await app.rightClick("id:sidebar-row-agent:terminal:tokyo:core:metrics");
  await app.chooseMenuItem("Rename");
  await app.waitFor("id:sidebar-rename-input");
  await app.type("id:sidebar-rename-input", "Metrics");
  await app.keyboard.press("enter");
  await app.waitFor(lastAction("renameAgent tokyo:core:metrics Metrics"));
});

test("sidebar rendered: a row opens as the button goes down, once per click", async () => {
  const app = await openSidebar();
  const opened = "label:Last action: openTarget local:core:review";
  // Released off the row, which is no click: only the button that went down can have opened it.
  await app.drag(agent("review"), { x: 400 });
  expect(app.shows(opened)).toBe(true);

  await app.press(agent("slow"));
  await app.press(agent("review"));
  expect(app.accessibility(opened)?.description).toBe("3 actions");
});

test("sidebar rendered: what folds waits for the release", async () => {
  const app = await openSidebar();
  await app.drag("id:sidebar-row-computer:tokyo", { x: 400 });
  expect(app.shows("id:sidebar-tail-computer:tokyo")).toBe(true);
});
