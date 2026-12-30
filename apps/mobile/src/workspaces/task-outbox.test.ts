import { createTestQueryClient } from "@sigo/state/testing";
import { expect, it, vi } from "vitest";

import { TaskOutbox, threadKey } from "./task-outbox.ts";
import type { Thread } from "./task-storage.ts";

const write = vi.hoisted(() => vi.fn());
vi.mock("../storage/offline-snapshot-db.ts", () => ({ withTaskStorage: write }));
vi.mock("../account/account-client.ts", () => ({ readStoredBearer: () => "bearer" }));
vi.mock("../security/access-scopes.ts", () => ({
  bearerReceipt: () => "session",
  mobileAccess: { isClosed: () => false, listen: () => () => {} },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));

const thread: Thread = {
  workspaceId: "workspace",
  subject: { kind: "task", id: "task" },
  threadId: null,
};

it("returns a reply to its editable draft if the phone cannot queue it", async () => {
  const outbox = new TaskOutbox(createTestQueryClient());
  const scope = { origin: "https://service.test", session: "session" };
  outbox.store.setState({ ready: true, scope });
  const first = { text: "First", mentions: [] };
  const next = { text: "@Sam", mentions: [{ label: "@Sam", start: 0, accountId: "sam" }] };
  const saving = Promise.withResolvers<void>();
  write
    .mockResolvedValue(undefined)
    .mockResolvedValueOnce(undefined)
    .mockReturnValueOnce(saving.promise);
  outbox.change(thread, first);
  outbox.send(thread);
  outbox.change(thread, next);
  saving.reject(new Error("Disk full"));
  await vi.waitFor(() =>
    expect(outbox.store.getState().entries.get(threadKey(thread))?.reply.reason).toBe(
      "Could not queue this reply.",
    ),
  );
  const reply = outbox.store.getState().entries.get(threadKey(thread))?.reply;
  expect(reply?.pending).toBeUndefined();
  expect(reply?.draft).toEqual({
    text: "First\n@Sam",
    mentions: [{ label: "@Sam", start: 6, accountId: "sam" }],
  });
});

it("recovers from a failed draft save once every affected thread is saved", async () => {
  const outbox = new TaskOutbox(createTestQueryClient());
  const scope = { origin: "https://service.test", session: "session" };
  outbox.store.setState({ ready: true, scope });
  const other = { ...thread, threadId: "other" };
  const draft = { text: "My reply", mentions: [] };
  write
    .mockResolvedValue(undefined)
    .mockRejectedValueOnce(new Error("Disk full"))
    .mockRejectedValueOnce(new Error("Disk full"));
  outbox.change(thread, draft);
  outbox.change(other, draft);
  await vi.waitFor(() => expect(outbox.store.getState().failed).toBe(true));
  outbox.change(other, { ...draft, text: "Second" });
  await Promise.resolve();
  expect(outbox.store.getState().failed).toBe(true);
  outbox.change(thread, { ...draft, text: "First" });
  await vi.waitFor(() => expect(outbox.store.getState().failed).toBe(false));
  outbox.send(thread);
  expect(outbox.store.getState().entries.get(threadKey(thread))?.reply.pending?.draft.text).toBe(
    "First",
  );
});

it("retries a failed initial read while the phone remains active", async () => {
  const outbox = new TaskOutbox(createTestQueryClient());
  write.mockRejectedValueOnce(new Error("Storage locked")).mockResolvedValueOnce([]);
  vi.useFakeTimers();
  const stop = outbox.start(new URL("https://service.test"));
  const suspend = outbox.resume();
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.store.getState()).toMatchObject({ ready: false, failed: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(outbox.store.getState()).toMatchObject({ ready: true, failed: false });
  } finally {
    suspend();
    stop?.();
    vi.useRealTimers();
  }
});

it("saves the latest draft after transient storage failure without another edit", async () => {
  const outbox = new TaskOutbox(createTestQueryClient());
  const scope = { origin: "https://service.test", session: "session" };
  outbox.store.setState({ ready: true, scope });
  const draft = { text: "Keep this draft", mentions: [] };
  const saved = Promise.withResolvers<void>();
  write.mockRejectedValueOnce(new Error("Disk full")).mockReturnValueOnce(saved.promise);
  vi.useFakeTimers();
  const suspend = outbox.resume();
  try {
    outbox.change(thread, draft);
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.store.getState().failed).toBe(true);
    const before = write.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(write.mock.calls).toHaveLength(before + 1);
    expect(outbox.store.getState().failed).toBe(true);
    saved.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.store.getState().failed).toBe(false);
    expect(outbox.store.getState().entries.get(threadKey(thread))?.reply.draft).toEqual(draft);
  } finally {
    saved.resolve();
    suspend();
    vi.useRealTimers();
  }
});
