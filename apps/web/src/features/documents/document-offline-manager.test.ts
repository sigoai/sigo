import "fake-indexeddb/auto";
import { createDocumentId, createWorkspaceDocumentListItem } from "@sigo/documents/contract";
import { afterEach, expect, it, vi } from "vitest";

import {
  abortWorkspaceOfflineDownloads,
  eraseAllDocumentOfflineReasons,
  eraseWorkspaceDocumentOfflineReasons,
  isDocumentAvailableOfflineReady,
  isDocumentPinnedOffline,
  recordDocumentOpenedOffline,
  syncRetainedWorkspaceDocuments,
  toggleDocumentAvailableOffline,
} from "./document-offline-manager.ts";

const workspaceId = "ws-download";
const doc = createWorkspaceDocumentListItem({ id: createDocumentId(1), title: "Notes" }, 1);
const options = {
  workspaceId,
  documents: [doc],
  serviceOrigin: "https://api.test",
  getToken: async () => "token",
};

afterEach(async () => {
  vi.unstubAllGlobals();
  await eraseAllDocumentOfflineReasons();
});

it("does not recreate a cleared offline record when a pending open finishes hydrating", async () => {
  const pending = recordDocumentOpenedOffline(workspaceId, doc.id, { markComplete: true });
  await eraseWorkspaceDocumentOfflineReasons(workspaceId);
  await pending;
  expect(isDocumentAvailableOfflineReady(workspaceId, doc.id)).toBe(false);
});

it("does not pin an old document into a replacement store for the same Workspace", async () => {
  const pinned = toggleDocumentAvailableOffline({
    ...options,
    documentId: doc.id,
    isOffline: true,
  });
  await eraseWorkspaceDocumentOfflineReasons(workspaceId);
  await recordDocumentOpenedOffline(workspaceId, doc.id);
  expect(await pinned).toBe(false);
  expect(isDocumentPinnedOffline(workspaceId, doc.id)).toBe(false);
});

it("restarts a download immediately when going back online before the old token arrives", async () => {
  let release!: (token: string) => void;
  const token = new Promise<string>((resolve) => {
    release = resolve;
  });
  const getToken = vi.fn(() => token);
  const fetch = vi.fn(async () =>
    Response.json({ kind: "up_to_date", changed: false, generation: 1, pushed: false }),
  );
  vi.stubGlobal("fetch", fetch);
  await recordDocumentOpenedOffline(workspaceId, doc.id);
  const interrupted = syncRetainedWorkspaceDocuments({ ...options, getToken });
  try {
    await vi.waitFor(() => expect(getToken).toHaveBeenCalledOnce());
    abortWorkspaceOfflineDownloads(workspaceId);
    const resumed = syncRetainedWorkspaceDocuments(options);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await resumed;
    expect(isDocumentAvailableOfflineReady(workspaceId, doc.id)).toBe(true);
  } finally {
    release("old-token");
    await interrupted;
  }
});

it("stops the rest of a pinned subtree when offline interrupts the first downloads", async () => {
  const children = Array.from({ length: 5 }, (_, index) =>
    createWorkspaceDocumentListItem(
      {
        id: createDocumentId(index + 2),
        title: "Child",
        parentId: doc.id,
      },
      index + 2,
    ),
  );
  let release!: (token: string) => void;
  const token = new Promise<string>((resolve) => {
    release = resolve;
  });
  const getToken = vi.fn(() => token);
  const fetch = vi.fn(async () =>
    Response.json({ kind: "up_to_date", changed: false, generation: 1, pushed: false }),
  );
  vi.stubGlobal("fetch", fetch);
  await toggleDocumentAvailableOffline({
    ...options,
    documents: [doc, ...children],
    documentId: doc.id,
    isOffline: true,
  });
  const interrupted = syncRetainedWorkspaceDocuments({
    ...options,
    documents: [doc, ...children],
    getToken,
  });
  try {
    await vi.waitFor(() => expect(getToken).toHaveBeenCalledTimes(4));
    abortWorkspaceOfflineDownloads(workspaceId);
  } finally {
    release("token");
  }
  await interrupted;
  expect(fetch).not.toHaveBeenCalled();
  expect(getToken).toHaveBeenCalledTimes(4);
});
