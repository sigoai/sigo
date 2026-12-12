import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { toast, Toaster } from "../../ui/sonner.tsx";
import { DesktopRequiredUpdateBanner, DesktopUpdateToastHost } from "./desktop-update-prompts.tsx";
import type { DesktopUpdateSnapshot, DesktopWorkbench } from "./desktop-workbench.ts";

const releaseUrl = "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0";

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

  const onChange = vi.fn((listener: (next: unknown) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  });

  const updates: NonNullable<DesktopWorkbench["updates"]> = {
    state: async () => snapshot,
    check,
    download,
    install,
    setAutoDownload,
    dismissVersion,
    openReleaseNotes,
    openDownloadPage,
    onChange,
  };
  const host = {
    titleBar: "native" as const,
    updates,
  } as unknown as DesktopWorkbench;

  return {
    host,
    emit,
    download,
    install,
    dismissVersion,
    openReleaseNotes,
    openDownloadPage,
    onChange,
    listenerCount: () => listeners.size,
  };
}

function renderWithHost(ui: ReactNode, host?: DesktopWorkbench) {
  const queryClient = createTestQueryClient();
  const rootRoute = createRootRouteWithContext<{ host?: DesktopWorkbench }>()({
    component: () => (
      <>
        {ui}
        <Toaster containerAriaLabel="Notifications" />
      </>
    ),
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

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
});

describe("DesktopUpdateToastHost", () => {
  test("does nothing in browser shells without a desktop host", async () => {
    renderWithHost(<DesktopUpdateToastHost />);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
    });
  });

  test("shows persistent toast for downloaded update and triggers install without dismissing version", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "downloaded",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    renderWithHost(<DesktopUpdateToastHost />, bridge.host);

    expect(await screen.findByText("Sigo v0.2.0 is ready")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Restart to update" }));

    expect(bridge.install).toHaveBeenCalledTimes(1);
    expect(bridge.dismissVersion).not.toHaveBeenCalled();
  });

  test("shows persistent toast for available_manual update and opens download page when canAutoUpdate is false", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: false,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    renderWithHost(<DesktopUpdateToastHost />, bridge.host);

    expect(await screen.findByText("Sigo v0.2.0 is available")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Download update" }));

    expect(bridge.openDownloadPage).toHaveBeenCalledTimes(1);
    expect(bridge.download).not.toHaveBeenCalled();
    expect(bridge.dismissVersion).not.toHaveBeenCalled();
  });

  test("triggers in-app download from persistent toast when available_manual has canAutoUpdate true", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: false,
      required: false,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    renderWithHost(<DesktopUpdateToastHost />, bridge.host);

    expect(await screen.findByText("Sigo v0.2.0 is available")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Download update" }));

    expect(bridge.download).toHaveBeenCalledTimes(1);
    expect(bridge.openDownloadPage).not.toHaveBeenCalled();
    expect(bridge.dismissVersion).not.toHaveBeenCalled();
  });

  test("brings back the restart action when installation of a dismissed update fails", async () => {
    const snapshot = {
      status: "downloaded",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      dismissedVersion: "0.2.0",
    } as const;
    const bridge = makeUpdatesBridge(snapshot);
    renderWithHost(<DesktopUpdateToastHost />, bridge.host);
    await waitFor(() => expect(bridge.listenerCount()).toBe(1));

    act(() => {
      bridge.emit({ ...snapshot, errorMessage: "Could not check for updates. Please try again." });
    });
    expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();

    const installError = "Could not install the update. Please try again.";
    act(() => {
      bridge.emit({ ...snapshot, installFailed: true, errorMessage: installError });
    });
    expect(await screen.findByText(installError)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Restart to update" }));
    expect(bridge.install).toHaveBeenCalledOnce();
  });

  test("persists dismissedVersion on Later, stays suppressed on remount, and re-shows on newer version", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: false,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    const first = renderWithHost(<DesktopUpdateToastHost />, bridge.host);
    expect(await screen.findByText("Sigo v0.2.0 is available")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Later" }));
    await waitFor(() => expect(bridge.dismissVersion).toHaveBeenCalledWith("0.2.0"));
    await waitFor(() => expect(screen.queryByText("Sigo v0.2.0 is available")).toBeNull());
    first.unmount();

    // Remounting with the same dismissedVersion must not re-show the toast for v0.2.0.
    renderWithHost(<DesktopUpdateToastHost />, bridge.host);
    await waitFor(() => {
      expect(screen.queryByText("Sigo v0.2.0 is available")).toBeNull();
    });

    // When a newer targetVersion arrives, the toast reappears.
    act(() => {
      bridge.emit({
        status: "downloaded",
        currentVersion: "0.1.0",
        autoDownload: true,
        required: false,
        canAutoUpdate: true,
        targetVersion: "0.3.0",
        dismissedVersion: "0.2.0",
        releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.3.0",
        downloadUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.3.0",
      });
    });

    expect(await screen.findByText("Sigo v0.3.0 is ready")).toBeVisible();
  });

  test("persists dismissedVersion when clicking the toast close button", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "downloaded",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    renderWithHost(<DesktopUpdateToastHost />, bridge.host);
    expect(await screen.findByText("Sigo v0.2.0 is ready")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Close toast" }));
    await waitFor(() => expect(bridge.dismissVersion).toHaveBeenCalledWith("0.2.0"));
  });

  test("dismisses toast programmatically without persisting dismissedVersion on unmount or when update becomes required", async () => {
    const bridge = makeUpdatesBridge({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: false,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    const view = renderWithHost(<DesktopUpdateToastHost />, bridge.host);
    expect(await screen.findByText("Sigo v0.2.0 is available")).toBeVisible();

    // Upgrading to required hides the toast so only the top banner is shown.
    act(() => {
      bridge.emit({
        status: "available_manual",
        currentVersion: "0.1.0",
        autoDownload: true,
        required: true,
        canAutoUpdate: false,
        targetVersion: "0.2.0",
        releaseNotesUrl: releaseUrl,
        downloadUrl: releaseUrl,
      });
    });
    await waitFor(() => expect(screen.queryByText("Sigo v0.2.0 is available")).toBeNull());
    expect(bridge.dismissVersion).not.toHaveBeenCalled();

    // Re-show optional update and unmount cleanly: must not record dismissedVersion.
    act(() => {
      bridge.emit({
        status: "downloaded",
        currentVersion: "0.1.0",
        autoDownload: true,
        required: false,
        canAutoUpdate: true,
        targetVersion: "0.2.0",
        releaseNotesUrl: releaseUrl,
        downloadUrl: releaseUrl,
      });
    });
    expect(await screen.findByText("Sigo v0.2.0 is ready")).toBeVisible();
    view.unmount();
    expect(bridge.dismissVersion).not.toHaveBeenCalled();
  });
});

describe("DesktopRequiredUpdateBanner", () => {
  test("does not render when update is optional or in browser shells", async () => {
    const bridge = makeUpdatesBridge({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: false,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    const first = renderWithHost(<DesktopRequiredUpdateBanner />, bridge.host);
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Update required" })).toBeNull();
    });
    first.unmount();

    renderWithHost(<DesktopRequiredUpdateBanner />);
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Update required" })).toBeNull();
    });
  });

  test("renders non-dismissible banner with action and release notes when minimumVersion is required", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: true,
      canAutoUpdate: false,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    renderWithHost(<DesktopRequiredUpdateBanner />, bridge.host);

    const banner = await screen.findByRole("region", { name: "Update required" });
    expect(banner).toHaveTextContent("Update to Sigo v0.2.0 required");
    expect(within(banner).queryByRole("button", { name: /close|dismiss|later/i })).toBeNull();

    await user.click(within(banner).getByRole("button", { name: "Release notes" }));
    expect(bridge.openReleaseNotes).toHaveBeenCalledTimes(1);

    await user.click(within(banner).getByRole("button", { name: "Download update" }));
    expect(bridge.openDownloadPage).toHaveBeenCalledTimes(1);

    // Once downloaded, primary action switches to Restart to update.
    act(() => {
      bridge.emit({
        status: "downloaded",
        currentVersion: "0.1.0",
        autoDownload: true,
        required: true,
        canAutoUpdate: true,
        targetVersion: "0.2.0",
        releaseNotesUrl: releaseUrl,
        downloadUrl: releaseUrl,
      });
    });

    const restart = await within(banner).findByRole("button", { name: "Restart to update" });
    await user.click(restart);
    expect(bridge.install).toHaveBeenCalledTimes(1);
  });

  test("triggers in-app download from required banner when available_manual has canAutoUpdate true", async () => {
    const user = userEvent.setup();
    const bridge = makeUpdatesBridge({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: false,
      required: true,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    renderWithHost(<DesktopRequiredUpdateBanner />, bridge.host);

    const banner = await screen.findByRole("region", { name: "Update required" });
    await user.click(within(banner).getByRole("button", { name: "Download update" }));

    expect(bridge.download).toHaveBeenCalledTimes(1);
    expect(bridge.openDownloadPage).not.toHaveBeenCalled();
  });

  test("shares a single ref-counted IPC onChange listener across multiple update consumers and unsubscribes on unmount", async () => {
    const bridge = makeUpdatesBridge({
      status: "available_manual",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: true,
      canAutoUpdate: true,
      targetVersion: "0.2.0",
      releaseNotesUrl: releaseUrl,
      downloadUrl: releaseUrl,
    });

    const view = renderWithHost(
      <>
        <DesktopUpdateToastHost />
        <DesktopRequiredUpdateBanner />
        <DesktopRequiredUpdateBanner />
      </>,
      bridge.host,
    );

    await screen.findAllByRole("region", { name: "Update required" });
    expect(bridge.onChange).toHaveBeenCalledTimes(1);
    expect(bridge.listenerCount()).toBe(1);

    view.unmount();
    expect(bridge.listenerCount()).toBe(0);
  });
});
