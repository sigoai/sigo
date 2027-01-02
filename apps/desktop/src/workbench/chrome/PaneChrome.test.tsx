import { expect, open, test } from "nsh/test";
import type { ShellCommand } from "sigo-native";

test("the title row names the pane, opens its menu, and updates alone", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
  });

  // Place and tools belong to the focused pane; the other one shows only its name.
  expect(app.layout("id:pane-title-row-p1")?.height).toBe(36);
  expect(app.shows("id:pane-place-p1")).toBe(true);
  expect(app.shows("id:pane-view-toggle-p1")).toBe(true);
  expect(app.shows("id:pane-place-p2")).toBe(false);
  expect(app.shows("id:pane-view-toggle-p2")).toBe(false);

  // Work shows a spinner even on the focused pane. Attention is only marked off focus.
  expect(app.shows("id:pane-needs-you-p2")).toBe(true);
  const initialMounts = app.workCounts().mountItems;
  await app.press("id:btn-p1-in-progress");
  expect(app.shows("id:pane-needs-you-p1")).toBe(false);
  expect(app.shows("id:pane-working-p1")).toBe(true);
  expect(app.workCounts().mountItems - initialMounts).toBeLessThan(initialMounts / 4);

  // The name of the focused pane opens the native menu; a secondary click opens it on any pane.
  await app.press("id:pane-title-button-p1");
  await app.press("id:btn-inspect-menu");
  expect(app.shows("text:menu:pane-menu-p1")).toBe(true);
  await app.rightClick("id:pane-title-row-p2");
  await app.press("id:btn-inspect-menu");
  expect(app.shows("text:menu:pane-menu-p2")).toBe(true);
  expect(app.shows("Copy terminal ID (vps-tokyo/t3)")).toBe(true);
  await app.rightClick("id:terminal-surface-slot-p1");
  await app.press("id:btn-inspect-menu");
  expect(app.shows("text:menu:pane-menu-p1")).toBe(true);

  // Rename happens in place, and Escape keeps the old name.
  await app.press("id:pane-title-button-p1");
  await app.press("id:btn-select-rename-pane");
  await app.waitFor("id:pane-rename-input-p1");
  expect(app.shows("id:pane-working-p1")).toBe(false);
  await app.keyboard.press("Escape");
  expect(app.shows("id:pane-rename-input-p1")).toBe(false);
  expect(app.shows("id:pane-working-p1")).toBe(true);
  await app.press("id:btn-p1-needs-you");
  expect(app.shows("id:pane-working-p1")).toBe(false);

  const beforeFocus = app.workCounts().mountItems;
  await app.press("id:btn-focus-p2");
  expect(app.shows("id:pane-place-p1")).toBe(false);
  expect(app.shows("id:pane-place-p2")).toBe(true);
  expect(app.shows("id:pane-needs-you-p2")).toBe(false);
  expect(app.workCounts().mountItems - beforeFocus).toBeLessThan(initialMounts / 2);
});

test("a Lent terminal says who looks after it, and Take back stays in sight", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
  });
  expect(app.shows("id:pane-take-back-p1")).toBe(false);
  await app.press("id:btn-p1-lent");
  await app.waitFor("text:Lent to PR acceptance");
  await app.press("id:btn-focus-p2");
  expect(app.shows("id:pane-take-back-p1")).toBe(true);
  expect(app.shows("id:pane-take-back-p2")).toBe(false);
});

test("bars inside a pane say what happens to it", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
  });

  await app.press("id:btn-p1-observing");
  // Not for the moment a pane needs to take control when it opens.
  expect(app.shows("id:terminal-pane-observing-p1")).toBe(false);
  await app.waitFor("id:terminal-pane-observing-p1");
  expect(app.shows("iPhone is typing here")).toBe(true);
  expect(app.shows("Continue here")).toBe(true);
  expect(app.shows("id:terminal-pane-take-control-p1")).toBe(true);
  // Sigo opens a pane without taking control. Nobody types there, so there is nothing to say.
  await app.press("id:btn-p1-vacant");
  expect(app.shows("id:terminal-pane-observing-p1")).toBe(false);
  await app.press("id:btn-p1-observing");

  await app.press("id:btn-p1-other-typed");
  expect(app.shows("iPad Pro just typed")).toBe(true);

  await app.press("id:btn-p1-upload");
  expect(app.shows("id:pane-upload-bar-p1")).toBe(true);
  expect(app.shows("screenshot.png")).toBe(true);

  await app.press("id:btn-p1-search");
  expect(app.shows("id:terminal-search-p1")).toBe(true);
  expect(app.shows("id:terminal-search-prev-p1")).toBe(true);
  expect(app.shows("id:terminal-search-next-p1")).toBe(true);

  await app.press("id:btn-p1-scrollback");
  expect(app.shows("id:terminal-scroll-latest-p1")).toBe(true);

  await app.press("id:btn-p1-exited");
  expect(app.shows("id:pane-exit-bar-p1")).toBe(true);
  expect(app.shows("Ended with an error")).toBe(true);
  expect(app.shows("Exit code 137.")).toBe(true);
  expect(app.shows("id:pane-exit-rerun-p1")).toBe(true);
  expect(app.shows("id:pane-exit-close-p1")).toBe(true);

  await app.press("id:btn-p1-offline");
  expect(app.shows("id:pane-offline-bar-p1")).toBe(true);
  expect(app.shows("id:pane-offline-retry-p1")).toBe(true);
});

test("an operation that needs approval is answered below the terminal, once at a time", async () => {
  const decided: unknown[][] = [];
  let state = "";
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
    modules: {
      "sigo-native": {
        "SigoInbox.decideOperationApproval": (...args: unknown[]) => {
          decided.push(args);
          return state;
        },
      },
    },
  });
  expect(app.shows("id:pane-approval-bar-p1")).toBe(false);
  await app.press("id:btn-p1-approval");
  await app.waitFor("codex asks for approval");
  expect(app.shows("id:pane-approval-bar-p2")).toBe(false);

  // Nobody knows whether this one arrived, so the person is told and can look.
  await app.press("id:pane-approval-approve-p1");
  await app.waitFor("Could not confirm the decision. Check the Request before trying again.");
  state = "declined";
  await app.press("id:pane-approval-decline-p1");
  await app.waitUntil(() => decided.length === 2);
  expect(decided.map(([, id, decision]) => [id, decision])).toEqual([
    ["operation-1", "approve"],
    ["operation-1", "decline"],
  ]);

  // The computer has to be there for an answer.
  await app.press("id:btn-p1-offline");
  expect(app.shows("id:pane-approval-bar-p1")).toBe(false);
});

test("the search field steps through matches with its fixed keys", async () => {
  const steps: ShellCommand[] = [];
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
    modules: {
      "sigo-native": {
        "SigoShell.dispatch": (intent: ShellCommand) => {
          if (intent.type === "navigatePaneSearch") steps.push(intent);
          return null;
        },
      },
    },
  });
  const next = { type: "navigatePaneSearch", direction: 1, paneId: "p1" };
  const previous = { type: "navigatePaneSearch", direction: -1, paneId: "p1" };
  const press = async (key: string) => {
    steps.length = 0;
    await app.keyboard.press(key);
    return [...steps];
  };

  expect(await press("cmd+g")).toEqual([]);
  await app.press("id:btn-p1-search");
  await app.waitFor("id:terminal-search-p1");
  expect(await press("enter")).toEqual([next]);
  expect(await press("shift+enter")).toEqual([previous]);
  expect(await press("cmd+g")).toEqual([next]);
  expect(await press("shift+cmd+g")).toEqual([previous]);

  await app.press("id:btn-p1-search");
  await app.waitUntil(() => !app.shows("id:terminal-search-p1"));
  expect(await press("cmd+g")).toEqual([]);
  expect(await press("shift+enter")).toEqual([]);
});

test("mounted terminal panes share the card background across focus, solo, and appearance changes", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
    colorScheme: "dark",
  });
  function expectPaneColors(paneId: string, background: string, foreground: string) {
    expect(app.viewStyle(`id:pane-card-${paneId}`)?.backgroundColor).toBe(`${background}ff`);
    expect(app.nativeProps(`id:pane-surface-${paneId}`)).toMatchObject({
      name: "sigo.pane",
      props: { palette: { background, foreground } },
    });
  }

  // Programs see the focused surface in every card, so focus changes report nothing new.
  function expectReportedColors(background: string, foreground: string) {
    for (const paneId of ["p1", "p2"]) {
      expect(app.nativeProps(`id:pane-surface-${paneId}`)).toMatchObject({
        props: { defaultColors: { background, foreground } },
      });
    }
  }

  expectPaneColors("p1", "#1d1d23", "#D4D4D9");
  expectPaneColors("p2", "#15151a", "#D4D4D9");
  expectReportedColors("#1d1d23", "#D4D4D9");
  await app.press("id:btn-focus-p2");
  expectPaneColors("p1", "#15151a", "#D4D4D9");
  expectPaneColors("p2", "#1d1d23", "#D4D4D9");
  expectReportedColors("#1d1d23", "#D4D4D9");

  await app.setColorScheme("light");
  expectPaneColors("p1", "#f6f6f7", "#27272A");
  expectPaneColors("p2", "#ffffff", "#27272A");
  expectReportedColors("#ffffff", "#27272A");
  await app.press("id:btn-p1-solo");
  expectPaneColors("p1", "#ffffff", "#27272A");

  // The only pane in view looks like the focused one, also in dark (decision 0168).
  await app.setColorScheme("dark");
  expectPaneColors("p1", "#1d1d23", "#D4D4D9");

  // Colors chosen in Settings replace the card's, also in what programs are told.
  await app.press("id:btn-contrast-colors");
  await app.waitUntil(() =>
    JSON.stringify(app.nativeProps("id:pane-surface-p1")).includes("#000000"),
  );
  for (const paneId of ["p1", "p2"]) {
    expect(app.nativeProps(`id:pane-surface-${paneId}`)).toMatchObject({
      props: { palette: { background: "#000000", foreground: "#FFFFFF" } },
    });
  }
  expectReportedColors("#000000", "#FFFFFF");
});

test("terminal keyboard status follows attachment and control while preserving the terminal surface", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
  });
  const surface = "id:pane-surface-p1";
  const terminal = app.nativeProps(surface);
  const frame = app.layout(surface);
  const status = "id:terminal-pane-keyboard-status-p1";
  expect(app.shows(status)).toBe(false);

  for (const label of [
    "Waiting for terminal...",
    "Taking control...",
    "Waiting for terminal input...",
    "Reviewing output. Press Enter to resume input.",
  ]) {
    await app.press("id:btn-p1-keyboard-status");
    expect(app.shows(label)).toBe(true);
    expect(app.nativeProps(surface)).toEqual(terminal);
    expect(app.layout(surface)).toEqual(frame);
  }

  await app.press("id:btn-p1-keyboard-status");
  expect(app.shows(status)).toBe(false);
  expect(app.layout(surface)).toEqual(frame);
});

test("Resize mode puts Cancel and Save in the title row of its pane alone", async () => {
  const app = await open("./PaneChrome.fixture.tsx", { width: 1120, height: 560 });
  expect(app.shows("id:pane-view-toggle-p1")).toBe(true);

  await app.press("id:btn-p1-resizing");
  expect(app.shows("Resizing")).toBe(true);
  expect(app.shows("Cancel")).toBe(true);
  expect(app.shows("id:pane-resize-save-p1")).toBe(true);
  expect(app.shows("id:pane-view-toggle-p1")).toBe(false);
  expect(app.shows("id:pane-resize-save-p2")).toBe(false);

  // At its smallest width only the keys fit.
  await app.press("id:btn-p1-resizing");
  expect(app.shows("esc")).toBe(true);
  expect(app.shows("Cancel")).toBe(false);
  expect(app.shows("Resizing")).toBe(false);

  await app.press("id:btn-p1-resizing");
  expect(app.shows("id:pane-resize-save-p1")).toBe(false);
  expect(app.shows("id:pane-view-toggle-p1")).toBe(true);
});

test("a worktree list that cannot be read says so", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    modules: {
      "sigo-native": {
        "SigoLayout.dispatch": () => Promise.reject(new Error("not a repository")),
      },
    },
  });
  await app.press("id:pane-title-button-p1");
  await app.press("id:btn-select-new-worktree");
  await app.waitFor("Could not list the worktrees of this Space");
  await app.waitFor("not a repository");
});

test("the top of terminal history says whether older output was dropped, clear of the other overlays", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
  });
  const notice = "id:terminal-history-boundary-p1";
  const bottomOf = (selector: string) => {
    const box = app.layout(selector);
    return box ? box.y + box.height : Number.NaN;
  };
  const surface = app.layout("id:pane-surface-p1");
  expect(app.shows(notice)).toBe(false);

  await app.press("id:btn-p1-history-earliest");
  expect(app.shows("Earliest available output")).toBe(true);
  expect(app.accessibility(notice)).toMatchObject({
    role: "status",
    name: "Earliest available output",
  });
  expect(app.layout("id:pane-surface-p1")).toEqual(surface);

  await app.press("id:btn-p1-history-trimmed");
  expect(app.shows("Earlier output exceeded retention limit")).toBe(true);
  expect(app.shows("Earliest available output")).toBe(false);

  // An open search bar and the keyboard status capsule stay readable above the notice.
  await app.press("id:btn-p1-search");
  expect(app.layout(notice)!.y).toBeGreaterThanOrEqual(bottomOf("id:terminal-search-p1"));
  await app.press("id:btn-p1-search");
  await app.press("id:btn-p1-keyboard-status");
  expect(app.shows("id:terminal-pane-keyboard-status-p1")).toBe(true);
  expect(app.layout(notice)!.y).toBeGreaterThanOrEqual(
    bottomOf("id:terminal-pane-keyboard-status-p1"),
  );

  // Leaving the top hides it, and so does a program on the alternate screen.
  await app.press("id:btn-p1-scrollback");
  expect(app.shows(notice)).toBe(false);
  await app.press("id:btn-p1-history-earliest");
  expect(app.shows(notice)).toBe(true);
  await app.press("id:btn-p1-alternate-screen");
  expect(app.shows(notice)).toBe(false);
  expect(app.shows("id:terminal-scroll-latest-p1")).toBe(false);
});

test("a pane whose terminal is mounted again tells its surface, even with the same terminal id", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
  });
  const surface = "id:pane-surface-p1";
  expect(app.nativeProps(surface)).toMatchObject({ props: { paneId: "p1", mountKey: 1 } });
  await app.press("id:btn-p1-replace-terminal");
  expect(app.nativeProps(surface)).toMatchObject({ props: { paneId: "p1", mountKey: 2 } });
});
