import { expect, open, test } from "nsh/test";

test("a load shows its shape after 300ms, and after 10 seconds it says so and offers a way out", async () => {
  const app = await open("./DeskStateEmptyWork.fixture.tsx", { platform: "macos", clock: {} });
  const long = "id:desk-state-loading-long";
  const shape = () => app.shows("id:desk-state-loading-pane");

  expect(shape()).toBe(false);
  await app.wait(350);
  expect(shape()).toBe(true);
  expect(app.shows(long)).toBe(false);

  await app.wait(10_000);
  expect(app.shows("Your terminals take longer than usual")).toBe(true);

  // Trying again starts the wait from the beginning.
  await app.press("id:empty-work-try-again");
  expect(app.shows(long)).toBe(false);
  await app.wait(9_000);
  expect(app.shows(long)).toBe(false);
  await app.wait(1_100);
  expect(app.shows(long)).toBe(true);
});

test("the files of a computer that is away stay beside the empty page after a restart", async () => {
  const app = await open("./DeskStateEmptyWork.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "macos",
    storage: { sigo_fixture_kept_files: "1" },
  });
  await app.waitFor("vps-tokyo is offline");
  expect(app.shows("AGENTS.md")).toBe(true);
  // Without a Space there are no tabs, but the two views stay above the card.
  await app.press("id:tab-changes");
  await app.waitUntil(() => !app.shows("AGENTS.md"));
  await app.press("id:tab-changes");
  await app.waitUntil(() => !app.shows("id:desk-right-rail-inline"));
});

const openKind = (kind: string) =>
  open("./DeskStateEmptyWork.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "macos",
    storage: { sigo_fixture_state: JSON.stringify({ kind }) },
  });
const COMPUTER = "id:sidebar-row-computer:local";

test("the first sidebar says what goes in each group, and the + of Bots leads to signing in", async () => {
  const app = await openKind("noSpace");
  await app.waitFor("The folders you work in.");
  expect(app.shows("They work while you are away.")).toBe(true);
  expect(app.shows(COMPUTER)).toBe(false);
  expect(app.accessibility("id:sidebar-group-add-bots")?.label).toBe("Sign in to create Bots");
  expect(app.accessibility("id:sidebar-group-add-spaces")?.label).toBe("New Space or computer");
});

test("the row of the only computer is there with its first Space, and while it has no core", async () => {
  for (const kind of ["emptySpace", "noCore"]) {
    const app = await openKind(kind);
    await app.waitFor(COMPUTER);
    expect(app.shows("The folders you work in.")).toBe(false);
  }
});
