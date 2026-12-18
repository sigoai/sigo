import type { MenuItemConstructorOptions } from "electron";
import { beforeEach, describe, expect, test, vi } from "vitest";

const menuTemplates: MenuItemConstructorOptions[][] = [];
const tooltips: string[] = [];

vi.mock("electron", () => {
  class MockTray {
    setToolTip(tip: string) {
      tooltips.push(tip);
    }
    setContextMenu(menu: { template: MenuItemConstructorOptions[] }) {
      menuTemplates.push(menu.template);
    }
    on() {
      return this;
    }
  }
  return {
    Tray: MockTray,
    Menu: {
      buildFromTemplate(template: MenuItemConstructorOptions[]) {
        return { template };
      },
    },
    nativeImage: {
      createFromBitmap() {
        return {
          setTemplateImage() {
            return undefined;
          },
        };
      },
    },
  };
});

import { SigoTray, trayUpdateAction } from "../src/tray.ts";
import type { DesktopUpdateSnapshot, DesktopUpdateStatus } from "../src/updates.ts";

function makeSnapshot(
  status: DesktopUpdateStatus,
  overrides: Partial<DesktopUpdateSnapshot> = {},
): DesktopUpdateSnapshot {
  return {
    status,
    currentVersion: "0.1.0",
    autoDownload: true,
    required: false,
    canAutoUpdate: true,
    ...overrides,
  };
}

function latestLabels(): string[] {
  const latest = menuTemplates.at(-1) ?? [];
  return latest.map((item) => (item.type === "separator" ? "---" : (item.label ?? "")));
}

describe("trayUpdateAction", () => {
  test("returns undefined for non-actionable update statuses", () => {
    const actions = { download: vi.fn(), install: vi.fn(), openDownloadPage: vi.fn() };
    const nonActionable: DesktopUpdateStatus[] = [
      "disabled",
      "idle",
      "checking",
      "up_to_date",
      "downloading",
      "installing",
      "error",
    ];
    for (const status of nonActionable) {
      expect(trayUpdateAction(makeSnapshot(status, { targetVersion: "0.2.0" }), actions)).toBe(
        undefined,
      );
    }
  });

  test("returns Restart to Update (vX.Y.Z) and triggers install for downloaded updates", () => {
    const download = vi.fn();
    const install = vi.fn();
    const openDownloadPage = vi.fn();
    const action = trayUpdateAction(makeSnapshot("downloaded", { targetVersion: "0.2.0" }), {
      download,
      install,
      openDownloadPage,
    });

    expect(action?.label).toBe("Restart to Update (v0.2.0)");
    action?.click();
    expect(install).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();
    expect(openDownloadPage).not.toHaveBeenCalled();
  });

  test("triggers in-app download for available_manual when canAutoUpdate is true, and opens download page when false", () => {
    const download = vi.fn();
    const install = vi.fn();
    const openDownloadPage = vi.fn();
    const autoCapable = trayUpdateAction(
      makeSnapshot("available_manual", {
        targetVersion: "0.2.0",
        autoDownload: false,
        canAutoUpdate: true,
      }),
      { download, install, openDownloadPage },
    );

    expect(autoCapable?.label).toBe("Download Update (v0.2.0)");
    autoCapable?.click();
    expect(download).toHaveBeenCalledTimes(1);
    expect(openDownloadPage).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();

    const manualOnly = trayUpdateAction(
      makeSnapshot("available_manual", { targetVersion: "0.2.0", canAutoUpdate: false }),
      { download, install, openDownloadPage },
    );

    expect(manualOnly?.label).toBe("Download Update (v0.2.0)");
    manualOnly?.click();
    expect(openDownloadPage).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(1);
    expect(install).not.toHaveBeenCalled();
  });
});

describe("SigoTray dynamic update action", () => {
  beforeEach(() => {
    menuTemplates.length = 0;
    tooltips.length = 0;
  });

  test("keeps the tray menu unchanged when there is no update action", () => {
    const tray = new SigoTray({ kind: "local_only" }, { open: vi.fn(), quit: vi.fn() });

    expect(latestLabels()).toEqual(["Local only", "Open Sigo", "---", "Quit Sigo"]);

    tray.setUpdateAction(undefined);
    expect(menuTemplates).toHaveLength(1);
  });

  test("inserts update action directly below Open Sigo even when tray status label has not changed", () => {
    const onInstall = vi.fn();
    const onDownload = vi.fn();
    const tray = new SigoTray({ kind: "online" }, { open: vi.fn(), quit: vi.fn() });
    expect(menuTemplates).toHaveLength(1);

    tray.setUpdateAction({ label: "Download Update (v0.2.0)", click: onDownload });
    expect(menuTemplates).toHaveLength(2);
    expect(latestLabels()).toEqual([
      "Online",
      "Open Sigo",
      "Download Update (v0.2.0)",
      "---",
      "Quit Sigo",
    ]);

    const downloadItem = menuTemplates.at(-1)?.[2];
    expect(downloadItem?.label).toBe("Download Update (v0.2.0)");
    downloadItem?.click?.(undefined as never, undefined, undefined as never);
    expect(onDownload).toHaveBeenCalledTimes(1);

    // Transition to downloaded update replaces the dynamic item in-place.
    tray.setUpdateAction({ label: "Restart to Update (v0.2.0)", click: onInstall });
    expect(menuTemplates).toHaveLength(3);
    expect(latestLabels()).toEqual([
      "Online",
      "Open Sigo",
      "Restart to Update (v0.2.0)",
      "---",
      "Quit Sigo",
    ]);

    const restartItem = menuTemplates.at(-1)?.[2];
    restartItem?.click?.(undefined as never, undefined, undefined as never);
    expect(onInstall).toHaveBeenCalledTimes(1);

    // Clearing the update action restores the compact default menu.
    tray.setUpdateAction(undefined);
    expect(menuTemplates).toHaveLength(4);
    expect(latestLabels()).toEqual(["Online", "Open Sigo", "---", "Quit Sigo"]);
  });

  test("preserves the dynamic update action across tray status transitions", () => {
    const tray = new SigoTray({ kind: "restarting" }, { open: vi.fn(), quit: vi.fn() });
    tray.setUpdateAction({ label: "Restart to Update (v0.3.0)", click: vi.fn() });
    tray.show({ kind: "online" });

    expect(latestLabels()).toEqual([
      "Online",
      "Open Sigo",
      "Restart to Update (v0.3.0)",
      "---",
      "Quit Sigo",
    ]);
  });
});
