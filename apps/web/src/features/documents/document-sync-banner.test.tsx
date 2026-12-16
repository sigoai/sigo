import { COLLAB_MAX_STATE_BYTES, COLLAB_SIZE_WARNING_THRESHOLD_BYTES } from "@sigo/collab/schema";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentSyncBanner } from "./document-sync-banner.tsx";

afterEach(() => {
  cleanup();
});

const OK_SIZE = {
  bytes: 1024,
  maxBytes: COLLAB_MAX_STATE_BYTES,
  warningThresholdBytes: COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
  status: "ok" as const,
};

describe("DocumentSyncBanner", () => {
  it("renders non-dismissible sync-error banner with exact Web and Desktop copy and triggers Retry", async () => {
    const user = userEvent.setup();
    const onRetrySync = vi.fn();

    const { rerender } = render(
      <DocumentSyncBanner
        isOffline={false}
        isDesktop={false}
        pendingChangesCount={3}
        syncError={{ code: "connection_failed", message: "503" }}
        saveError={null}
        size={OK_SIZE}
        retrying={false}
        onRetrySync={onRetrySync}
        onRetrySave={vi.fn()}
      />,
    );

    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("3 changes not synced");
    expect(banner).toHaveTextContent(
      "Keep editing. Changes are saved in this browser and sync when you retry.",
    );
    expect(screen.queryByRole("button", { name: /dismiss|close/i })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetrySync).toHaveBeenCalledTimes(1);

    // Desktop copy uses "on this computer" and singular "1 change not synced".
    rerender(
      <DocumentSyncBanner
        isOffline={false}
        isDesktop={true}
        pendingChangesCount={1}
        syncError={{ code: "connection_failed", message: "503" }}
        saveError={null}
        size={OK_SIZE}
        retrying={false}
        onRetrySync={onRetrySync}
        onRetrySave={vi.fn()}
      />,
    );
    const desktopBanner = screen.getByRole("status");
    expect(desktopBanner).toHaveTextContent("1 change not synced");
    expect(desktopBanner).toHaveTextContent(
      "Keep editing. Changes are saved on this computer and sync when you retry.",
    );
  });

  it("hides sync-error banner while offline so the top bar owns Offline status", () => {
    render(
      <DocumentSyncBanner
        isOffline={true}
        isDesktop={false}
        pendingChangesCount={2}
        syncError={{ code: "connection_failed", message: "offline" }}
        saveError={null}
        size={OK_SIZE}
        retrying={false}
        onRetrySync={vi.fn()}
        onRetrySave={vi.fn()}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders save-error banner with alert role, prioritizes it over sync-error, and triggers Retry", async () => {
    const user = userEvent.setup();
    const onRetrySave = vi.fn();

    const { rerender } = render(
      <DocumentSyncBanner
        isOffline={true}
        isDesktop={false}
        pendingChangesCount={3}
        syncError={{ code: "connection_failed", message: "503" }}
        saveError={{ code: "quota_exceeded", message: "Quota exceeded" }}
        size={OK_SIZE}
        retrying={false}
        onRetrySync={vi.fn()}
        onRetrySave={onRetrySave}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Changes cannot be saved");
    expect(alert).toHaveTextContent("Editing is paused. Storage in this browser is full.");
    expect(screen.queryByRole("button", { name: /dismiss|close/i })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetrySave).toHaveBeenCalledTimes(1);

    rerender(
      <DocumentSyncBanner
        isOffline={false}
        isDesktop={true}
        pendingChangesCount={3}
        syncError={null}
        saveError={{ code: "quota_exceeded", message: "Quota exceeded" }}
        size={OK_SIZE}
        retrying={false}
        onRetrySync={vi.fn()}
        onRetrySave={onRetrySave}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Editing is paused. This computer is out of disk space.",
    );
  });

  it("renders approaching-limit warning near 512 KB and over-limit rejection alert when exceeded", () => {
    const { rerender } = render(
      <DocumentSyncBanner
        isOffline={false}
        isDesktop={false}
        pendingChangesCount={0}
        syncError={null}
        saveError={null}
        size={{
          bytes: 420 * 1024,
          maxBytes: COLLAB_MAX_STATE_BYTES,
          warningThresholdBytes: COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
          status: "approaching",
        }}
        retrying={false}
        onRetrySync={vi.fn()}
        onRetrySave={vi.fn()}
      />,
    );

    const warning = screen.getByRole("status");
    expect(warning).toHaveTextContent("Approaching the 512 KB size limit");
    expect(warning).toHaveTextContent("420 KB of 512 KB used");

    rerender(
      <DocumentSyncBanner
        isOffline={false}
        isDesktop={false}
        pendingChangesCount={0}
        syncError={null}
        saveError={null}
        size={{
          bytes: COLLAB_MAX_STATE_BYTES + 1024,
          maxBytes: COLLAB_MAX_STATE_BYTES,
          warningThresholdBytes: COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
          status: "exceeded",
        }}
        retrying={false}
        onRetrySync={vi.fn()}
        onRetrySave={vi.fn()}
      />,
    );

    const exceeded = screen.getByRole("alert");
    expect(exceeded).toHaveTextContent("Document size limit reached");
    expect(exceeded).toHaveTextContent(
      "This Document has reached the 512 KB size limit. Remove content before adding more.",
    );
  });
});
