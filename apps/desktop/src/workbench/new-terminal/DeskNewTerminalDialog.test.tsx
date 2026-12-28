import { expect, open, test } from "nsh/test";
import type { LayoutCommand } from "sigo-native";

const openDialog = async (state: string, modules = {}) => {
  const app = await open("./DeskNewTerminalDialog.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
    modules,
    storage: { sigo_fixture_state: JSON.stringify({ state }) },
  });
  await app.waitFor("id:desk-new-terminal-dialog");
  return app;
};

test("starts what was used last in the Space in front with one key", async () => {
  const app = await openDialog("ready");
  expect(app.shows("Start Claude Code")).toBe(true);
  expect(app.shows("id:desk-new-terminal-task-name")).toBe(false);
  await app.keyboard.press("Meta+Enter");
  await app.waitFor(
    'text:intent:{"type":"createTab","target":{"environmentId":"local","coreId":"core-fixture"},"spaceId":"space-sigo","command":"claude"}',
  );
  expect(app.shows("id:desk-new-terminal-dialog")).toBe(false);
});

test("the agents stand three in a row, and Pi starts with its own command", async () => {
  const app = await openDialog("ready");
  const tile = (key: string) => app.layout(`id:desk-new-terminal-program-${key}`);
  const [claude, opencode, antigravity, last] = ["claude", "opencode", "antigravity", "shell"].map(
    tile,
  );
  expect(opencode?.y).toBe(claude?.y);
  expect(antigravity?.x).toBe(claude?.x);
  expect(antigravity?.y).toBeGreaterThan(claude?.y ?? 0);
  expect(last?.y).toBe(antigravity?.y);
  expect(last?.x).toBe(opencode?.x);
  await app.press("id:desk-new-terminal-program-pi");
  await app.press("id:desk-new-terminal-submit");
  await app.waitFor(
    'text:intent:{"type":"createTab","target":{"environmentId":"local","coreId":"core-fixture"},"spaceId":"space-sigo","command":"pi"}',
  );
});

test("another place turns the splits off, and a typed command and name are used", async () => {
  const app = await openDialog("ready");
  await app.press("id:desk-new-terminal-program-shell");
  expect(app.shows("Start terminal")).toBe(true);
  await app.press("id:desk-new-terminal-options");
  await app.press("id:desk-new-terminal-place-splitRight");
  await app.press("id:desk-new-terminal-where");
  await app.chooseMenuItem("media");
  expect(app.shows("Mac mini")).toBe(true);
  await app.type("id:desk-new-terminal-command-input", "htop");
  await app.type("id:desk-new-terminal-task-name", "Load");
  await app.press("id:desk-new-terminal-submit");
  await app.waitFor(
    'text:intent:{"type":"createTab","target":{"environmentId":"mini","coreId":"core-fixture"},"spaceId":"space-media","command":"htop","name":"Load"}',
  );
});

test("the menu of places can make a worktree of the chosen Space", async () => {
  const intents: unknown[] = [];
  const app = await openDialog("ready", {
    "sigo-native": {
      "SigoLayout.dispatch": (intent: LayoutCommand) => {
        intents.push(intent);
        return {};
      },
    },
  });
  await app.press("id:desk-new-terminal-where");
  await app.chooseMenuItem("media");
  await app.press("id:desk-new-terminal-where");
  await app.chooseMenuItem("New worktree of media…");
  expect(intents).toEqual([
    {
      type: "openWorktreePicker",
      mode: "new",
      target: { environmentId: "mini", coreId: "core-fixture" },
      spaceId: "space-media",
    },
  ]);
  expect(app.shows("id:desk-new-terminal-dialog")).toBe(false);
});

test("an agent the computer does not have cannot be chosen, and the dialog says so", async () => {
  const app = await openDialog("notInstalled");
  await app.waitFor("Codex is not installed on Mac mini.");
  expect(app.enabled("id:desk-new-terminal-program-codex")).toBe(false);
  expect(app.enabled("id:desk-new-terminal-program-claude")).toBe(true);
});

test("says what went wrong under Where and keeps the dialog", async () => {
  const app = await openDialog("failed");
  await app.press("id:desk-new-terminal-submit");
  await app.waitFor("id:desk-new-terminal-error");
  expect(app.shows("The folder of media is no longer on Mac mini. Choose another place.")).toBe(
    true,
  );
  expect(app.shows("Start Claude Code")).toBe(true);
});

test("the filled button keeps its size and says that it works", async () => {
  const app = await openDialog("starting");
  const before = app.layout("id:desk-new-terminal-submit");
  await app.press("id:desk-new-terminal-submit");
  await app.waitFor("Starting…");
  expect(app.layout("id:desk-new-terminal-submit")?.width).toBe(before?.width);
});
