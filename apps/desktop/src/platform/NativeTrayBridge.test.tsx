import { expect, test } from "nsh/test";

import {
  createNativeTrayPresenter,
  type TrayMenuHandlers,
  type TrayProjection,
  parseTrayProjection,
} from "./NativeTrayBridge.tsx";

function onlineProjection(overrides: Partial<TrayProjection> = {}): TrayProjection {
  return {
    status: "Online",
    items: [
      { id: "status", label: "Online", enabled: false, action: "none" },
      { id: "open-sigo", label: "Open Sigo", enabled: true, action: "open-window" },
      { id: "go-offline", label: "Go offline", enabled: true, action: "go-offline" },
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
    items: [
      { id: "status", label: "Online", enabled: false, action: "none" },
      { id: "open-sigo", label: "Open Sigo", enabled: true, action: "open-window" },
      { id: "desktop-update-action", label, enabled: true, action },
      { id: "go-offline", label: "Go offline", enabled: true, action: "go-offline" },
      { id: "separator", label: "---", enabled: false, action: "none" },
      { id: "quit-sigo", label: "Quit Sigo", enabled: true, action: "quit" },
    ],
  };
}

function recordingHandlers(events: string[]): TrayMenuHandlers {
  return {
    onOpenWindow: () => events.push("open-window"),
    onOpenSettings: () => events.push("open-settings"),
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
  expect(parsed?.items[2]?.action).toBe("go-offline");
  expect(parseTrayProjection(JSON.stringify({ status: "Online", items: [] }))?.items).toEqual([]);
  expect(
    parseTrayProjection(
      JSON.stringify({
        status: "Online",
        items: [{ id: "go-offline", label: "Go offline", enabled: true, action: "unknown" }],
      }),
    ),
  ).toBe(null);
  expect(parseTrayProjection(JSON.stringify({ status: 7, items: [] }))).toBe(null);
  expect(parseTrayProjection(JSON.stringify({ status: "Online", items: "nope" }))).toBe(null);
  expect(
    parseTrayProjection(
      JSON.stringify({
        status: "Online",
        items: [{ id: "go-offline", label: "Go offline", enabled: "yes", action: "go-offline" }],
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
    JSON.stringify({ ...projection, revision: 7, clickedIds: ["go-offline"] }),
  );
  expect(withDiagnostics).not.toBe(null);
  expect(present(withDiagnostics!)).toBe(false);
  expect(commits.length).toBe(1);

  const offline = onlineProjection({
    status: "Offline",
    items: [
      { id: "status", label: "Offline", enabled: false, action: "none" },
      { id: "open-sigo", label: "Open Sigo", enabled: true, action: "open-window" },
      { id: "go-online", label: "Go online", enabled: true, action: "go-online" },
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
  const goOffline = displayedOnline.find((item) => item.label === "Go offline");
  goOffline?.onSelect?.();
  expect(events[events.length - 1]).toBe("click:go-offline");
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
