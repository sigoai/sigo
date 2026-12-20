import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import type { DesktopUpdateSnapshot, DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { DesktopGeneral } from "./desktop-general.tsx";
import { DesktopUpdatesSection } from "./desktop-updates.tsx";

function renderWithHost(ui: React.ReactNode, host?: DesktopWorkbench) {
  const queryClient = createTestQueryClient();
  const rootRoute = createRootRouteWithContext<{ host?: DesktopWorkbench }>()({
    component: () => ui,
  });
  const router = createRouter({
    routeTree: rootRoute,
    context: { ...(host && { host }) },
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function makeUpdatesBridge(initial: DesktopUpdateSnapshot) {
  let snapshot = initial;
  const listeners = new Set<(next: unknown) => void>();
  const emit = (next: DesktopUpdateSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener(next);
  };
  const check = vi.fn(async () => snapshot);
  const download = vi.fn(async () => snapshot);
  const install = vi.fn(async () => undefined);
  const setAutoDownload = vi.fn(async (enabled: boolean) => {
    const next = { ...snapshot, autoDownload: enabled };
    emit(next);
    return next;
  });
  const dismissVersion = vi.fn(async (version: string) => {
    const next = { ...snapshot, dismissedVersion: version };
    emit(next);
    return next;
  });
  const openReleaseNotes = vi.fn(async () => undefined);
  const openDownloadPage = vi.fn(async () => undefined);

  const updates: NonNullable<DesktopWorkbench["updates"]> = {
    state: async () => snapshot,
    check,
    download,
    install,
    setAutoDownload,
    dismissVersion,
    openReleaseNotes,
    openDownloadPage,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    updates,
    emit,
    check,
    download,
    install,
    setAutoDownload,
    openReleaseNotes,
    openDownloadPage,
  };
}

describe("DesktopUpdatesSection", () => {
  test("is not rendered by DesktopGeneral in browser shells without a desktop host", async () => {
    renderWithHost(<DesktopGeneral />);
    expect(await screen.findByRole("region", { name: "This computer" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Updates" })).toBeNull();
  });

  test("renders current version, manual check, release notes, download button, error alert, and auto-download toggle", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "idle",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: true,
    });
    const host = {
      titleBar: "native" as const,
      updates: bridge.updates,
    } as unknown as DesktopWorkbench;

    renderWithHost(<DesktopUpdatesSection />, host);

    const section = await screen.findByRole("region", { name: "Updates" });
    expect(await within(section).findByText("Sigo 0.1.0")).toBeVisible();

    await user.click(within(section).getByRole("button", { name: "Check for updates" }));
    expect(bridge.check).toHaveBeenCalledTimes(1);

    // Transition to available_manual and verify release notes + download actions.
    bridge.emit({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: false,
      targetVersion: "0.2.0",
      releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
      downloadUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
    });

    expect(await within(section).findByText("Sigo 0.2.0 is available")).toBeVisible();
    await user.click(within(section).getByRole("button", { name: "Release notes" }));
    expect(bridge.openReleaseNotes).toHaveBeenCalledTimes(1);
    await user.click(within(section).getByRole("button", { name: "Download update" }));
    expect(bridge.openDownloadPage).toHaveBeenCalledTimes(1);

    // Toggle Download updates automatically switch.
    const autoSwitch = within(section).getByRole("switch", {
      name: "Download updates automatically",
    });
    expect(autoSwitch).toBeChecked();
    await user.click(autoSwitch);
    expect(bridge.setAutoDownload).toHaveBeenCalledWith(false);
    expect(autoSwitch).not.toBeChecked();

    // Transition to manual check error and confirm redacted error alert renders.
    bridge.emit({
      status: "error",
      currentVersion: "0.1.0",
      autoDownload: false,
      required: false,
      canAutoUpdate: false,
      errorMessage: "Could not check for updates. Please try again.",
    });
    expect(
      await within(section).findByText("Could not check for updates. Please try again."),
    ).toBeVisible();
  });

  test("triggers in-app download when available_manual has canAutoUpdate, renders progress bar, restart button, and installing state", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: false,
      required: false,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
      downloadUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
    });
    const host = {
      titleBar: "native" as const,
      updates: bridge.updates,
    } as unknown as DesktopWorkbench;

    renderWithHost(<DesktopUpdatesSection />, host);

    const section = await screen.findByRole("region", { name: "Updates" });
    expect(await within(section).findByText("Sigo 0.2.0 is available")).toBeVisible();

    // When canAutoUpdate is true, Download update triggers in-app download instead of opening browser.
    await user.click(within(section).getByRole("button", { name: "Download update" }));
    expect(bridge.download).toHaveBeenCalledTimes(1);
    expect(bridge.openDownloadPage).not.toHaveBeenCalled();

    // Downloading state displays Progress bar and percentage label, disabling manual check.
    bridge.emit({
      status: "downloading",
      currentVersion: "0.1.0",
      autoDownload: false,
      required: false,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
      downloadUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
      progress: { percent: 42.4, transferredBytes: 4240, totalBytes: 10000 },
    });

    expect(await within(section).findByText("Downloading update (42%)…")).toBeVisible();
    const progressBar = within(section).getByRole("progressbar", {
      name: "Update download progress",
    });
    expect(progressBar).toHaveAttribute("aria-valuenow", "42");
    // The status row is the update now, so it offers no manual check.
    expect(within(section).queryByRole("button", { name: "Check for updates" })).toBeNull();

    // Downloaded state renders Restart to update button and calls install().
    bridge.emit({
      status: "downloaded",
      currentVersion: "0.1.0",
      autoDownload: false,
      required: false,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
      downloadUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
    });

    const restartButton = await within(section).findByRole("button", {
      name: "Restart to update",
    });
    await user.click(restartButton);
    expect(bridge.install).toHaveBeenCalledTimes(1);

    // Installing state renders Restarting to update... and disables check & switch.
    bridge.emit({
      status: "installing",
      currentVersion: "0.1.0",
      autoDownload: false,
      required: false,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
      downloadUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
    });

    expect(await within(section).findByText("Restarting to update…")).toBeVisible();
    expect(within(section).getByRole("button", { name: "Restart to update" })).toBeDisabled();
    expect(
      within(section).getByRole("switch", { name: "Download updates automatically" }),
    ).toBeDisabled();
  });

  test("keeps Restart to update available while surfacing errorMessage when a background check fails after download", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "downloaded",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
      downloadUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
      errorMessage: "Could not check for updates. Please try again.",
    });
    const host = {
      titleBar: "native" as const,
      updates: bridge.updates,
    } as unknown as DesktopWorkbench;

    renderWithHost(<DesktopUpdatesSection />, host);

    const section = await screen.findByRole("region", { name: "Updates" });
    expect(await within(section).findByText("Sigo 0.2.0 is ready")).toBeVisible();
    expect(within(section).getByText("You have 0.1.0. Your terminals keep running")).toBeVisible();
    expect(
      within(section).getByText("Could not check for updates. Please try again."),
    ).toBeVisible();

    // The ready update replaces the version row, so Restart to update is its one action.
    expect(within(section).queryByRole("button", { name: "Check for updates" })).toBeNull();
    await user.click(within(section).getByRole("button", { name: "Restart to update" }));
    expect(bridge.install).toHaveBeenCalledTimes(1);
  });
});

describe("DesktopGeneral", () => {
  test("puts This computer first, with Start at login inside it and no Startup section", async () => {
    const user = userEvent.setup();
    const set = vi.fn(async (openAtLogin: boolean) => ({ openAtLogin }));
    const host = {
      titleBar: "native" as const,
      onHostDaemonChange: () => () => undefined,
      onLoginItemChange: () => () => undefined,
      loginItem: { state: async () => ({ openAtLogin: true }), set },
      computerService: {
        state: async () => ({ status: "running", serving: true, busy: false }),
        change: vi.fn(async () => true),
      },
    } as unknown as DesktopWorkbench;

    renderWithHost(<DesktopGeneral />, host);

    expect(await screen.findByText("Online")).toBeVisible();
    const computer = screen.getByRole("region", { name: "This computer" });
    expect(screen.getAllByRole("region")[0]).toBe(computer);
    expect(screen.queryByRole("region", { name: "Startup" })).toBeNull();
    const startAtLogin = await within(computer).findByRole("switch", { name: "Start at login" });
    expect(startAtLogin).toHaveAccessibleDescription(
      "Starts in the background when you log in, with no window",
    );
    expect(startAtLogin).toBeChecked();
    await user.click(startAtLogin);
    expect(set).toHaveBeenCalledWith(false);
  });

  test("keeps This computer to the status and moves Remove Sigo to Advanced, where it confirms", async () => {
    const user = userEvent.setup();
    const change = vi.fn(async () => true);
    const host = {
      titleBar: "native" as const,
      onHostDaemonChange: () => () => undefined,
      onLoginItemChange: () => () => undefined,
      computerService: {
        state: async () => ({ status: "attention", serving: false, busy: false }),
        change,
      },
    } as unknown as DesktopWorkbench;

    renderWithHost(<DesktopGeneral />, host);

    expect(await screen.findByText("Can't go online")).toBeVisible();
    const computer = screen.getByRole("region", { name: "This computer" });
    // Going online is the fix after attention, so it is the accent action.
    expect(within(computer).getByRole("button", { name: "Go online" })).toHaveClass("bg-accent");
    expect(within(computer).queryByRole("button", { name: "Remove…" })).toBeNull();

    const advanced = await screen.findByRole("region", { name: "Advanced" });
    await user.click(within(advanced).getByRole("button", { name: "Remove…" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Remove Sigo from this computer?",
    });
    const confirm = within(dialog).getByRole("button", { name: "Remove Sigo" });
    expect(confirm).toHaveClass("bg-danger");
    expect(change).not.toHaveBeenCalled();
    await user.click(confirm);
    expect(change).toHaveBeenCalledWith("uninstall");
  });
});
