import { expect, test } from "nsh/test";

import {
  createNativeTrayPresenter,
  type NativeTrayCommit,
  type TrayMenuHandlers,
  type TrayProjection,
  parseTrayProjection,
} from "./NativeTrayBridge.tsx";

function onlineProjection(overrides: Partial<TrayProjection> = {}): TrayProjection {
  return {
    status: "Online",
    dimmed: false,
    items: [
      { id: "status", label: "Online", enabled: false, action: "none" },
      { id: "open-sigo", label: "Open Sigo", enabled: true, action: "open-window" },
      {
        id: "turn-off",
        label: "Turn off on this computer",
        enabled: true,
        action: "turn-off",
      },
      { id: "separator", label: "---", enabled: false, action: "none" },
      { id: "quit-sigo", label: "Quit Sigo", enabled: true, action: "quit" },
    ],
    ...overrides,
  };
}

function updateProjection(action: "update-download" | "update-install"): TrayProjection {
  const label =
    action === "update-download" ? "Download Update (v0.2.0)" : "Restart to Update (v0.2.0)";
  return {
    status: "Online",
    dimmed: false,
    items: [
      { id: "status", label: "Online", enabled: false, action: "none" },
      { id: "open-sigo", label: "Open Sigo", enabled: true, action: "open-window" },
      { id: "desktop-update-action", label, enabled: true, action },
      {
        id: "turn-off",
        label: "Turn off on this computer",
        enabled: true,
        action: "turn-off",
      },
      { id: "separator", label: "---", enabled: false, action: "none" },
      { id: "quit-sigo", label: "Quit Sigo", enabled: true, action: "quit" },
    ],
  };
}

function recordingHandlers(events: string[]): TrayMenuHandlers {
  return {
    onOpenWindow: () => events.push("open-window"),
    onNewAgent: () => events.push("new-agent"),
    onSignIn: () => events.push("sign-in"),
    onOpenUpdates: () => events.push("open-updates"),
    onClickItem: (itemId) => events.push(`click:${itemId}`),
    onUpdateAction: (action) => events.push(`update:${action}`),
    onQuit: () => events.push("quit"),
  };
}

test("parseTrayProjection requires typed actions and drops diagnostic-only fields", () => {
  const raw = JSON.stringify({
    ...onlineProjection(),
    revision: 99,
    clickedIds: ["open-sigo"],
  });
  const parsed = parseTrayProjection(raw);
  expect(parsed?.items[2]?.action).toBe("turn-off");
  expect(
    parseTrayProjection(JSON.stringify({ status: "Online", dimmed: false, items: [] }))?.items,
  ).toEqual([]);
  expect(
    parseTrayProjection(
      JSON.stringify({
        status: "Online",
        dimmed: false,
        items: [
          { id: "turn-off", label: "Turn off on this computer", enabled: true, action: "unknown" },
        ],
      }),
    ),
  ).toBe(null);
  for (const bad of [{ status: 7 }, { items: "nope" }, { dimmed: "no" }]) {
    const value = { status: "Online", dimmed: false, items: [], ...bad };
    expect(parseTrayProjection(JSON.stringify(value))).toBe(null);
  }
  expect(
    parseTrayProjection(
      JSON.stringify({
        status: "Online",
        dimmed: false,
        items: [
          {
            id: "turn-off",
            label: "Turn off on this computer",
            enabled: "yes",
            action: "turn-off",
          },
        ],
      }),
    ),
  ).toBe(null);
  expect(parseTrayProjection("{not-json")).toBe(null);
});

test("equal tray projections commit once and diagnostic revisions commit zero times", () => {
  const commits: string[] = [];
  const present = createNativeTrayPresenter(recordingHandlers([]), (commit) => {
    commits.push(commit.signature);
  });

  const projection = onlineProjection();
  expect(present(projection)).toBe(true);
  expect(commits.length).toBe(1);

  // Fresh equal-value projection from a signal update.
  expect(present(onlineProjection())).toBe(false);
  // Diagnostics that are not part of the typed projection.
  const withDiagnostics = parseTrayProjection(
    JSON.stringify({ ...projection, revision: 7, clickedIds: ["turn-off"] }),
  );
  expect(withDiagnostics).not.toBe(null);
  expect(present(withDiagnostics!)).toBe(false);
  expect(commits.length).toBe(1);

  const offline = onlineProjection({
    status: "Sigo is turned off on this computer",
    dimmed: true,
    items: [
      {
        id: "status",
        label: "Sigo is turned off on this computer",
        enabled: false,
        action: "none",
      },
      { id: "open-sigo", label: "Open Sigo", enabled: true, action: "open-window" },
      { id: "turn-on", label: "Turn on", enabled: true, action: "turn-on" },
      { id: "separator", label: "---", enabled: false, action: "none" },
      { id: "quit-sigo", label: "Quit Sigo", enabled: true, action: "quit" },
    ],
  });
  expect(present(offline)).toBe(true);
  expect(commits.length).toBe(2);
  expect(commits[0]).not.toBe(commits[1]);
});

test("menu actions dispatch from the displayed projection while the menu updates", () => {
  const events: string[] = [];
  const commits: Array<{ readonly menu: unknown; readonly signature: string }> = [];
  const present = createNativeTrayPresenter(recordingHandlers(events), (commit) => {
    commits.push(commit);
  });

  expect(present(updateProjection("update-download"))).toBe(true);
  const displayedDownload = commits[0]!.menu as Array<{
    label?: string;
    onSelect?: () => void;
  }>;
  const downloadItem = displayedDownload.find((item) => item.label?.startsWith("Download Update"));
  expect(downloadItem?.onSelect).toBeDefined();
  downloadItem?.onSelect?.();
  expect(events).toEqual(["open-updates", "update:update-download"]);

  // Displayed menu updates while tracking; each menu keeps its displayed action.
  expect(present(updateProjection("update-install"))).toBe(true);
  const displayedRestart = commits[1]!.menu as Array<{
    label?: string;
    onSelect?: () => void;
  }>;
  const restartItem = displayedRestart.find((item) => item.label?.startsWith("Restart to Update"));
  expect(restartItem?.onSelect).toBeDefined();
  restartItem?.onSelect?.();
  downloadItem?.onSelect?.();
  expect(events).toEqual([
    "open-updates",
    "update:update-download",
    "open-updates",
    "update:update-install",
    "open-updates",
    "update:update-download",
  ]);

  const displayedOnline = commits[0]!.menu as Array<{
    label?: string;
    onSelect?: () => void;
  }>;
  const turnOff = displayedOnline.find((item) => item.label === "Turn off on this computer");
  turnOff?.onSelect?.();
  expect(events[events.length - 1]).toBe("click:turn-off");
});

test("equal labels with a changed typed action still commit the displayed menu", () => {
  const commits: string[] = [];
  const present = createNativeTrayPresenter(recordingHandlers([]), (commit) => {
    commits.push(commit.signature);
  });
  const base = updateProjection("update-download");
  const sameLabelDifferentAction: TrayProjection = {
    ...base,
    items: base.items.map((item) =>
      item.id === "desktop-update-action" ? { ...item, action: "update-install" } : item,
    ),
  };
  expect(present(base)).toBe(true);
  expect(present(sameLabelDifferentAction)).toBe(true);
  expect(commits).toHaveLength(2);
  expect(commits[0]).not.toBe(commits[1]);
});

test("New agent and Sign in bring the window, and the icon dims while terminals are off", () => {
  const events: string[] = [];
  const commits: NativeTrayCommit[] = [];
  const present = createNativeTrayPresenter(recordingHandlers(events), (commit) => {
    commits.push(commit);
  });
  present(
    onlineProjection({
      items: [
        { id: "sign-in", label: "Sign in…", enabled: true, action: "sign-in" },
        { id: "new-agent", label: "New agent", enabled: true, action: "new-agent" },
        { id: "turn-off", label: "Turn off", enabled: true, action: "turn-off" },
      ],
    }),
  );
  present(onlineProjection({ dimmed: true }));
  for (const item of commits[0]?.menu ?? []) if ("onSelect" in item) item.onSelect?.();
  expect(events).toEqual(
    ["open-window", "sign-in", "open-window", "new-agent"].concat("click:turn-off"),
  );
  expect(commits.map(({ dimmed }) => dimmed)).toEqual([false, true]);
});
