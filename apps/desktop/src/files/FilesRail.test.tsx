import { expect, open, test } from "nsh/test";

test("DeskFiles right rail shows Files or Changes, filter, and keyboard selection", async () => {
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

  // The two views are chosen above the card; the card starts with its folder.
  await app.press("id:tab-changes");
  await app.waitFor("id:files-changes-view");
  expect(app.shows("id:files-changes-list")).toBe(true);
  expect(app.shows("id:files-changes-lines")).toBe(true);
  expect(app.layout("id:files-rail-header")?.height).toBe(44);

  // Back to Files, and open the filter
  await app.press("id:tab-files");
  expect(app.shows("id:files-changes-lines")).toBe(false);
  await app.press("id:files-filter-toggle");
  await app.waitFor("id:files-filter-bar");
});

test("a long name gives way in Changes, and the counts keep their column", async () => {
  const app = await open("./DeskFiles.fixture.tsx", {
    width: 1440,
    height: 900,
    storage: { sigo_fixture_state: JSON.stringify({ files: "long" }) },
  });
  await app.waitFor("id:files-changes-list");
  expect(app.shows("+14,366")).toBe(true);
  const box = (testID: string) => {
    const layout = app.layout(`id:${testID}`);
    if (!layout) throw new Error(`${testID} is not laid out`);
    const { x, y, width, height } = layout;
    return { right: Math.round(x + width), middle: Math.round(y + height / 2) };
  };
  const recording =
    "apps/desktop/src/terminal/fixtures/recordings/terminal-session-with-scrollback-and-resize.fixture.json";
  const long = box(`files-change-counts-${recording}`);
  expect(long.right).toBe(box("files-change-counts-package.json").right);
  expect(long.middle).toBe(box(`files-change-row-${recording}`).middle);
  expect(long.right).toBeLessThan(box(`files-change-row-${recording}`).right);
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

async function openState(fixture: string, state: Record<string, string>) {
  return open(fixture, {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    storage: {
      sigo_fixture_state: JSON.stringify(state),
      sigo_fixture_theme: "dark",
    },
  });
}

test("the rail, FilePeek and a file pane show a failed read with a next step and Try again", async () => {
  const surfaces = [
    {
      app: await openState("./DeskFiles.fixture.tsx", { files: "error", titlebar: "mac" }),
      error: "id:files-error-notice",
      label:
        "Could not load files. The folder is not available. Open a terminal in it and try again.",
      retry: "id:files-error-retry",
      restored: "id:files-tree-row-AGENTS.md",
    },
    {
      app: await openState("./FilePeek.fixture.tsx", { peek: "error" }),
      error: "id:file-peek-error",
      label:
        "Could not open this file. The file is outside the folders of your terminals. Open a terminal in its folder and try again.",
      retry: "id:file-peek-error-retry",
      restored: "id:file-peek-code",
    },
    {
      app: await openState("./FilePeek.fixture.tsx", { peek: "paneError" }),
      error: "id:file-pane-error-pane-file-1",
      label:
        "Could not open this file. The file is outside the folders of your terminals. Open a terminal in its folder and try again.",
      retry: "id:file-pane-error-retry-pane-file-1",
      restored: "id:file-pane-code-pane-file-1",
    },
  ];
  for (const { app, error, label, retry, restored } of surfaces) {
    expect(app.shows(error)).toBe(true);
    expect(app.shows(restored)).toBe(false);
    const element = app.accessibility(error);
    expect(element?.role).toBe("alert");
    expect(element?.label).toBe(label);
    await app.press(retry);
    await app.waitFor(restored);
    expect(app.shows(error)).toBe(false);
  }
});

test("a file pane shows the same loading, deleted, offline, binary and image states as the peek", async () => {
  const deleted = "This file was deleted. This is what was in it.";
  const offline = "This computer is offline. This is the last version read.";
  const states = [
    { state: "loading", part: "loading" },
    { state: "binary", part: "binary" },
    { state: "image", part: "image" },
    { state: "gone", part: "code", strip: deleted },
    { state: "offline", part: "code", strip: offline },
  ] as const;
  const surfaces = [
    { peek: (state: string) => state, id: (part: string) => `id:file-peek-${part}` },
    {
      peek: (state: string) => `pane${state.charAt(0).toUpperCase()}${state.slice(1)}`,
      id: (part: string) => `id:file-pane-${part}-pane-file-1`,
    },
  ];
  for (const surface of surfaces) {
    for (const expected of states) {
      const app = await openState("./FilePeek.fixture.tsx", {
        peek: surface.peek(expected.state),
      });
      expect(app.shows(surface.id(expected.part))).toBe(true);
      expect(app.shows(surface.id("code"))).toBe(expected.part === "code");
      expect(app.shows(surface.id("status-strip"))).toBe("strip" in expected);
      if ("strip" in expected) {
        expect(app.shows(expected.strip)).toBe(true);
        // The last version read stays readable.
        expect(app.shows("const GAP = 6;")).toBe(true);
      }
    }
  }
});

test("a file that changes on disk keeps the reader's scroll position", async () => {
  const app = await open("./FileLiveUpdate.fixture.tsx", {
    width: 800,
    height: 600,
    colorScheme: "dark",
    reducedMotion: true,
  });
  const top = (note: string) => app.layout(`text:line 40 ${note}`)?.y ?? 0;
  const atStart = top("before");
  await app.scroll("id:file-pane-code-live", 500);
  const scrolled = top("before");
  expect(scrolled).toBeLessThan(atStart);
  await app.press("id:change-file");
  await app.waitFor("line 40 after");
  expect(top("after")).toBe(scrolled);
});

test("Reveal in Finder says why it failed and what to do next", async () => {
  const app = await openState("./FilePeek.fixture.tsx", { peek: "binary" });

  // The fixture's file does not exist on this machine, so the native check refuses it.
  expect(app.shows("Reveal in Finder")).toBe(true);
  await app.press("id:file-peek-binary-reveal");
  await app.waitFor("Check whether it was moved or deleted, then try again.");
});

async function openRail(files: string) {
  return open("./DeskFiles.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    storage: {
      sigo_fixture_state: JSON.stringify({ files, titlebar: "mac" }),
      sigo_fixture_theme: "dark",
    },
  });
}

test("Changes without rows says why, and says nothing while it loads", async () => {
  const clean = await openRail("clean");
  expect(clean.shows("No working-tree changes")).toBe(true);
  expect(clean.shows("Not a Git repository")).toBe(false);

  const outside = await openRail("nogit");
  expect(outside.shows("Not a Git repository")).toBe(true);
  expect(outside.shows("No working-tree changes")).toBe(false);

  const loading = await openRail("changesLoading");
  expect(loading.shows("id:files-changes-loading")).toBe(true);
  expect(loading.shows("id:files-changes-empty")).toBe(false);
});

test("the filter counts every match and says when the list stops early", async () => {
  const cut = await openRail("truncated");
  expect(cut.shows("5,312 files")).toBe(true);
  expect(cut.shows("Showing the first 2,000")).toBe(true);

  const whole = await openRail("filter");
  expect(whole.shows("2 files")).toBe(true);
  expect(whole.shows("id:files-filter-truncated")).toBe(false);

  const empty = await openRail("ready");
  await empty.press("id:files-filter-toggle");
  await empty.waitFor("id:files-filter-input");
  expect(empty.shows("id:files-filter-count")).toBe(false);
});

test("an offline computer shows its files with their age and says why one does not open", async () => {
  const app = await openRail("offline");
  expect(app.shows("vps-tokyo is offline")).toBe(true);
  expect(
    app.shows("These are its files from 4 minutes ago. They open again when it is back."),
  ).toBe(true);
  expect(app.shows("id:files-offline-refused")).toBe(false);

  await app.press("id:files-tree-row-AGENTS.md");
  await app.waitFor("id:files-offline-refused");
  expect(app.shows("Cannot open AGENTS.md while offline.")).toBe(true);

  // Nobody opened this folder before the computer went away, so its rows are not known.
  await app.press("id:files-tree-row-.agents");
  await app.waitFor("Cannot open .agents while offline.");
});
