import { expect, test } from "vitest";

import { trackPendingDocumentCreate } from "./document-create-tracker.ts";
import {
  countPendingDocumentChanges,
  INITIAL_DOCUMENT_SYNC_STATE,
} from "./document-editor-helpers.ts";

function sessionWith(body: string, title = "") {
  return {
    getPlainText: () => body,
    getTitle: () => title,
    getSyncState: () => ({ ...INITIAL_DOCUMENT_SYNC_STATE, pendingChangesCount: 1 }),
  };
}

test("an untouched new Document adds nothing to the change that creates it", async () => {
  let finishCreate = () => {};
  const create = new Promise<void>((resolve) => {
    finishCreate = resolve;
  });
  trackPendingDocumentCreate("doc-new", create);

  expect(countPendingDocumentChanges(sessionWith(""), "doc-new")).toBe(0);
  expect(countPendingDocumentChanges(sessionWith("Rollout notes"), "doc-new")).toBe(1);
  expect(countPendingDocumentChanges(sessionWith("", "Rollout"), "doc-new")).toBe(1);

  finishCreate();
  await create;
  await Promise.resolve();
  await Promise.resolve();
  expect(countPendingDocumentChanges(sessionWith(""), "doc-new")).toBe(1);
});

test("an existing Document reports unsynced changes even when it is empty", () => {
  expect(countPendingDocumentChanges(sessionWith(""), "doc-existing")).toBe(1);
});
