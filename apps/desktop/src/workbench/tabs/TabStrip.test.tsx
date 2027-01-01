import { type App, expect, open, test } from "nsh/test";

const SIZE = { width: 1168, height: 160 } as const;

function openStrip(state: Readonly<Record<string, unknown>> = {}, width: number = SIZE.width) {
  return open("./TabStrip.fixture.tsx", {
    ...SIZE,
    width,
    platform: "macos",
    storage: { sigo_fixture_state: JSON.stringify(state) },
  });
}

const tabKey = (app: App, id: string) => app.accessibility(`id:tab-key-${id}`)?.name;

test("a tab says its name and state, and the front one has the close button and the light", async () => {
  const app = await openStrip();
  expect(app.layout("id:tab-strip")?.height).toBe(44);
  expect(app.layout("id:tab-tab-1")?.height).toBe(30);
  // The light ends where the card starts.
  const [strip, light] = [app.layout("id:tab-strip"), app.layout("id:tab-light")];
  expect((light?.y ?? 0) + (light?.height ?? 0)).toBe((strip?.y ?? 0) + 44);
  expect(app.shows("label:Computer slowdown check, needs you")).toBe(true);
  expect(app.shows("label:Audit terminal shortcuts, done")).toBe(true);
  // What needs you in the front tab is in view already.
  expect(app.shows("id:tab-mark-tab-1")).toBe(false);
  expect(app.shows("id:tab-mark-tab-2")).toBe(true);
  expect(app.shows("id:tab-close-tab-1")).toBe(true);
  expect(app.shows("id:tab-close-tab-2")).toBe(false);
  expect(app.shows("id:tab-light")).toBe(true);
  expect(app.shows("id:tab-more")).toBe(false);

  await app.press("id:tab-tab-2");
  expect(app.shows('{"type":"selectTab","spaceId":"space-1","tabId":"tab-2"}')).toBe(true);
  expect(app.shows("id:tab-close-tab-2")).toBe(true);
  expect(app.shows("id:tab-mark-tab-2")).toBe(false);
  expect(app.shows("id:tab-mark-tab-1")).toBe(true);
});

test("no tab moves when another one comes to the front", async () => {
  const app = await openStrip();
  const places = () => ["tab-1", "tab-2", "tab-3"].map((id) => app.layout(`id:tab-slot-${id}`));
  const before = places();
  await app.press("id:tab-tab-2");
  expect(app.shows("id:tab-close-tab-2")).toBe(true);
  expect(places()).toEqual(before);
});

test("a tab under the pointer has the close button and keeps its width; middle click closes", async () => {
  const app = await openStrip();
  const before = app.layout("id:tab-slot-tab-3");
  await app.hover("id:tab-tab-2");
  expect(app.shows("id:tab-close-tab-2")).toBe(true);
  expect(app.shows("id:tab-mark-tab-2")).toBe(false);
  expect(app.layout("id:tab-slot-tab-3")).toEqual(before);
  await app.press("id:tab-close-tab-2");
  expect(app.shows('{"type":"closeTab","spaceId":"space-1","tabId":"tab-2"}')).toBe(true);
  expect(app.shows("id:tab-tab-2")).toBe(false);

  await app.press("id:tab-tab-3", { button: "middle" });
  expect(app.shows("id:tab-tab-3")).toBe(false);
});

test("double-click renames in place; Enter saves and Escape does not", async () => {
  const app = await openStrip();
  await app.press("id:tab-tab-4");
  await app.press("id:tab-tab-4");
  await app.waitFor("id:tab-rename-input");
  await app.type("id:tab-rename-input", "web server");
  await app.keyboard.press("Enter");
  expect(app.shows("id:tab-rename-input")).toBe(false);
  expect(app.shows("label:web server")).toBe(true);

  await app.rightClick("id:tab-tab-1");
  await app.press("id:pick-tab-rename");
  await app.waitFor("id:tab-rename-input");
  await app.type("id:tab-rename-input", "other");
  await app.keyboard.press("Escape");
  expect(app.shows("id:tab-rename-input")).toBe(false);
  expect(app.shows("label:other")).toBe(false);

  // The command renames the front tab, and the tabs beside it do not move for the field.
  const beside = app.layout("id:tab-slot-tab-2");
  await app.press("id:btn-rename-command");
  await app.waitFor("id:tab-rename-input");
  expect(app.layout("id:tab-slot-tab-2")).toEqual(beside);
  await app.type("id:tab-rename-input", "server");
  await app.keyboard.press("Enter");
  expect(
    app.shows('{"type":"renameTab","spaceId":"space-1","tabId":"tab-4","name":"server"}'),
  ).toBe(true);
});

test("arrow keys go through the tabs, a drag or the menu moves one", async () => {
  const app = await openStrip();
  await app.keyboard.press("Tab");
  await app.keyboard.press("ArrowRight");
  expect(app.shows("id:tab-close-tab-2")).toBe(true);

  await app.drag("id:tab-tab-1", "id:tab-tab-3");
  expect(app.shows('{"type":"moveTab","spaceId":"space-1","tabId":"tab-1","index":2}')).toBe(true);
  await app.rightClick("id:tab-tab-2");
  await app.press("id:pick-tab-move-end");
  expect(app.shows('{"type":"moveTab","spaceId":"space-1","tabId":"tab-2","index":3}')).toBe(true);
});

test("overflowing tabs scroll horizontally and open a searchable tab list popover with direct close", async () => {
  const app = await openStrip({ tabs: "many" });
  expect(app.shows("id:tab-scroll")).toBe(true);
  // Every tab remains mounted in the scrollable strip rather than being swapped out.
  expect(app.shows("id:tab-tab-8")).toBe(true);
  expect(app.shows("label:10 tabs, 2 need you, 2 working")).toBe(true);

  await app.press("id:tab-more");
  await app.waitFor("id:tab-list-popover");
  expect(app.shows("id:tab-list-item-tab-8")).toBe(true);

  // Filter tabs via search input inside the popover.
  await app.type("id:tab-list-search", "Android");
  expect(app.shows("id:tab-list-item-tab-10")).toBe(true);
  expect(app.shows("id:tab-list-item-tab-8")).toBe(false);

  await app.press("id:tab-list-search-clear");
  expect(app.shows("id:tab-list-item-tab-8")).toBe(true);

  // Direct close removes a background tab without switching the active tab.
  await app.press("id:tab-list-close-tab-9");
  expect(app.shows("id:tab-list-item-tab-9")).toBe(false);
  expect(app.shows("id:tab-tab-9")).toBe(false);
  expect(app.shows("id:tab-close-tab-1")).toBe(true);

  // Selecting a tab in the popover switches to it and keeps all sibling tabs in place.
  await app.press("id:tab-list-item-tab-8");
  expect(app.shows("id:tab-close-tab-8")).toBe(true);
  expect(app.shows("id:tab-tab-6")).toBe(true);
  expect(app.shows("id:tab-tab-5")).toBe(true);
});

test("+ starts a terminal or an agent found on the computer; the missing ones come last", async () => {
  const app = await openStrip({ tabs: "none" });
  expect(app.shows("id:tab-light")).toBe(false);
  await app.press("id:tab-create");
  await app.press("id:btn-menu");
  expect(
    app.shows(
      "Terminal | (Start an agent) | Claude Code | Codex | Antigravity | Pi | (OpenCode (not installed)) | - | New terminal… | New scratch terminal | - | New worktree… | Open worktree…",
    ),
  ).toBe(true);
  await app.press("id:pick-create-agent-codex");
  expect(app.shows('{"type":"createAgentTab","preset":"codex","spaceId":"space-1"}')).toBe(true);
});

test("Files and Changes end the strip; the open one is filled, and a press on it closes the card", async () => {
  const app = await openStrip();
  const filled = () =>
    ["files", "changes"].filter((view) => app.viewStyle(`id:tab-${view}`)?.backgroundColor);
  expect(filled()).toEqual([]);
  expect(app.shows("Changes")).toBe(true);
  // A closed card is not kept up, so there is no number to show.
  expect(app.shows("id:tab-changes-count")).toBe(false);
  await app.press("id:tab-files");
  expect(filled()).toEqual(["files"]);
  expect(app.shows("id:tab-changes-count")).toBe(true);
  await app.press("id:tab-changes");
  expect(filled()).toEqual(["changes"]);
  await app.press("id:tab-changes");
  expect(filled()).toEqual([]);
});

test("a short strip keeps the icons and leaves out the words", async () => {
  const app = await openStrip({}, 640);
  await app.waitUntil(() => (app.layout("id:tab-changes")?.width ?? 0) === 28);
  expect(app.accessibility("id:tab-files")?.label).toBe("Files");
});

test("the menu of an agent's tab has the rows of the agent, and closes it", async () => {
  const app = await openStrip();
  await app.rightClick("id:tab-tab-2");
  await app.press("id:btn-menu");
  expect(
    app.shows(
      "Rename | Move | - | Pin | (Mark as unread) | Remind in 1 hour | - | Mute (push only) | Lend to a Bot… | - | Close",
    ),
  ).toBe(true);
  await app.rightClick("id:tab-tab-2");
  await app.press("id:pick-agent-pin");
  expect(app.shows("pin local:core:terminal-2")).toBe(true);

  await app.rightClick("id:tab-tab-2");
  await app.press("id:pick-tab-close");
  expect(app.shows("id:tab-tab-2")).toBe(false);

  // A plain terminal has no agent to speak of.
  await app.rightClick("id:tab-tab-4");
  await app.press("id:btn-menu");
  expect(app.shows("Rename | Move | - | Close")).toBe(true);
});

test("a tab comes to the front as the button goes down", async () => {
  const app = await openStrip();
  // Released off the tab, which is no click: only the button that went down can have selected it.
  await app.drag("id:tab-tab-2", { y: 90 });
  expect(app.shows("id:tab-close-tab-2")).toBe(true);
  expect(app.shows("id:tab-close-tab-1")).toBe(false);
});

test("while Command is held the icons are keys, and nothing else changes", async () => {
  const app = await openStrip();
  const places = () =>
    ["tab-1", "tab-2", "tab-3", "tab-4"].map((id) => app.layout(`id:tab-slot-${id}`));
  const before = places();
  await app.press("id:btn-command-down");
  // A quick shortcut is over before the keys come.
  expect(app.shows("id:tab-key-tab-1")).toBe(false);
  await app.waitFor("id:tab-key-tab-1");
  expect(tabKey(app, "tab-4")).toBe("4");
  expect(places()).toEqual(before);
  expect(app.shows("id:tab-mark-tab-2")).toBe(true);
  expect(app.shows("id:tab-close-tab-1")).toBe(true);
  expect(app.shows("label:Audit terminal shortcuts, done")).toBe(true);

  // They stay for the next key of the same hold.
  await app.press("id:btn-command-down");
  expect(app.shows("id:tab-key-tab-1")).toBe(true);
  // The Command palette takes the keys for its rows.
  await app.press("id:btn-palette");
  expect(app.shows("id:tab-key-tab-1")).toBe(false);
  await app.press("id:btn-palette");
  expect(app.shows("id:tab-key-tab-1")).toBe(true);
  await app.press("id:btn-command-up");
  expect(app.shows("id:tab-key-tab-1")).toBe(false);
});

test("the key of a tab is its place among all tabs, also when the strip overflows", async () => {
  const app = await openStrip({ tabs: "many" });
  await app.press("id:tab-more");
  await app.waitFor("id:tab-list-popover");
  await app.press("id:tab-list-item-tab-8");
  await app.press("id:btn-command-down");
  await app.waitFor("id:tab-key-tab-8");
  expect(tabKey(app, "tab-5")).toBe("5");
  expect(tabKey(app, "tab-8")).toBe("8");
});
