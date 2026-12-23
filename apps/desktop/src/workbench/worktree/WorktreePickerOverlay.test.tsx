import { expect, open, test } from "nsh/test";

const openPicker = async (mode: string) => {
  const app = await open("./WorktreePickerOverlay.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
    storage: { sigo_fixture_state: JSON.stringify({ mode }) },
  });
  await app.waitFor("id:worktree-picker-dialog");
  return app;
};

test("a new worktree waits for a name, then is made from the branch in front", async () => {
  const app = await openPicker("creating");
  expect(
    app.shows(
      "Starts from the last commit of feat/sigo-13. Changes that are not committed stay there.",
    ),
  ).toBe(true);
  await app.keyboard.press("Meta+Enter");
  expect(app.shows("text:intent:")).toBe(true);
  await app.type("id:worktree-picker-branch-input", "fix/sidebar-folders");
  await app.keyboard.press("Meta+Enter");
  await app.waitFor('text:intent:{"type":"enterWorktreeBranch","branch":"fix/sidebar-folders"}');
  expect(app.shows("Creating…")).toBe(true);
});

test("a branch that has a worktree is opened instead", async () => {
  const app = await openPicker("blank");
  await app.type("id:worktree-picker-branch-input", "feat/inbox");
  expect(app.shows("feat/inbox has a worktree already. Open it, or type another name.")).toBe(true);
  await app.press("id:worktree-picker-confirm");
  await app.waitFor(
    'text:intent:{"type":"enterWorktree","path":"/Users/dev/Code/sigo.worktrees/feat+inbox"}',
  );
});

test("the list opens a worktree by arrow keys and Return, and by a press", async () => {
  const app = await openPicker("open");
  expect(app.shows("Copies of sigo on MacBook Pro")).toBe(true);
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("Enter");
  await app.waitFor(
    'text:intent:{"type":"enterWorktree","path":"/Users/dev/Code/sigo.worktrees/feat+inbox"}',
  );
  await app.press("id:worktree-option-/Users/dev/Code/sigo.worktrees/fix+terminal-shortcuts");
  await app.waitFor(
    'text:intent:{"type":"enterWorktree","path":"/Users/dev/Code/sigo.worktrees/fix+terminal-shortcuts"}',
  );
});

test("a search that finds nothing offers to make that branch", async () => {
  const app = await openPicker("open");
  await app.type("id:worktree-picker-filter-input", "fix/sidebar-folders");
  await app.waitFor("No worktree with this name");
  await app.press("id:worktree-picker-create");
  await app.waitFor('text:intent:{"type":"enterWorktreeBranch","branch":"fix/sidebar-folders"}');
});

test("Escape closes both", async () => {
  for (const mode of ["blank", "open"]) {
    const app = await openPicker(mode);
    await app.keyboard.press("Escape");
    expect(app.shows("id:worktree-picker-dialog")).toBe(false);
  }
});
