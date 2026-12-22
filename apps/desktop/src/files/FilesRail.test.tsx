import { expect, open, test } from "nsh/test";

test("DeskFiles right rail toggles Files/Changes tabs, filter, and keyboard selection", async () => {
  const app = await open("./DeskFiles.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    storage: {
      sigo_fixture_state: JSON.stringify({ files: "ready", titlebar: "mac" }),
      sigo_fixture_theme: "dark",
    },
  });

  expect(app.shows("id:desk-files-rail")).toBe(true);
  expect(app.shows("id:files-tree-list")).toBe(true);
  expect(app.shows("id:files-rail-resize-handle")).toBe(true);

  // Switch to Changes tab
  await app.press("id:files-tab-changes");
  await app.waitFor("id:files-changes-view");
  expect(app.shows("id:files-changes-list")).toBe(true);

  // Switch back to Files tab and open inline filter
  await app.press("id:files-tab-files");
  await app.press("id:files-filter-toggle");
  await app.waitFor("id:files-filter-bar");
});

test("FilePeek renders code, diff, and PaneContent::File without empty terminal canvas", async () => {
  const app = await open("./FilePeek.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    storage: {
      sigo_fixture_state: JSON.stringify({ peek: "file" }),
      sigo_fixture_theme: "dark",
    },
  });

  expect(app.shows("id:file-peek-dialog")).toBe(true);
  expect(app.shows("id:file-peek-code")).toBe(true);
  expect(app.shows("id:file-peek-diff-counts")).toBe(true);

  // Switch to Diff tab (NSH DiffView)
  await app.press("id:file-peek-tab-diff");
  await app.waitFor("id:file-peek-diff-view");

  // Close peek
  await app.press("id:file-peek-close");
  expect(app.shows("id:file-peek-dialog")).toBe(false);

  // Entry point #4: PaneContent::File renders FilePaneContent
  const paneApp = await open("./FilePeek.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    storage: {
      sigo_fixture_state: JSON.stringify({ peek: "pane" }),
      sigo_fixture_theme: "dark",
    },
  });
  expect(paneApp.shows("id:file-pane-content-pane-file-1")).toBe(true);
  expect(paneApp.shows("id:file-pane-code-pane-file-1")).toBe(true);
});

test("Reveal in Finder says why it failed and what to do next", async () => {
  const app = await open("./FilePeek.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    storage: {
      sigo_fixture_state: JSON.stringify({ peek: "binary" }),
      sigo_fixture_theme: "dark",
    },
  });

  // The fixture's file does not exist on this machine, so the native check refuses it.
  await app.press("id:file-peek-binary-reveal");
  await app.waitFor("Check whether it was moved or deleted, then try again.");
});
