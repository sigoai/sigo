import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";

import {
  bindCollabWorkspace,
  clearAllCollabStorage,
  clearWorkspaceCollabStorage,
  openCollabDocument,
  hasLocalCollabDocument,
  listCollabDrafts,
} from "./client.ts";

const options = {
  workspaceId: "ws",
  roomId: "document-body:doc",
  serviceOrigin: "https://api.test",
  getToken: () => "token",
};
const bind = (generation: number, accountId = "alice") =>
  bindCollabWorkspace({ ...options, accountId, recoveryGeneration: generation });
afterEach(async () => clearAllCollabStorage());

it("isolates old offline edits even when room generations coincide and fences the original sender", async () => {
  bind(1);
  const first = openCollabDocument({ ...options, online: false });
  await first.localReady;
  first.appendParagraph("offline draft");
  await first.flushPersistence();
  expect(await hasLocalCollabDocument("ws", options.roomId)).toBe(true);
  bind(2);
  const connectWebSocket = vi.fn((_url: string) => new Promise<never>(() => {}));
  const next = openCollabDocument({ ...options, connectWebSocket });
  await next.localReady;
  await vi.waitFor(() => expect(connectWebSocket).toHaveBeenCalledOnce());
  const query = new URL(connectWebSocket.mock.calls[0][0]).searchParams;
  expect(query.get("recoveryGeneration")).toBe("2");
  expect(query.get("collabContract")).toBe("2");
  expect(next.getMarkdown()).toBe("");
  first.connect();
  expect(first.getStatus()).toBe("closed");
  await clearWorkspaceCollabStorage("ws");
  expect(next.getStatus()).toBe("revoked");
  await next.destroy();
  await first.destroy();
});

it("keeps prior drafts isolated by principal and removes them on revocation", async () => {
  bind(1);
  const session = openCollabDocument({ ...options, online: false });
  await session.localReady;
  session.appendParagraph("Private");
  await session.flushPersistence();
  bind(2, "bob");
  expect(session.getMarkdown()).toBe("");
  expect(await listCollabDrafts("ws")).toEqual([]);
  bind(2);
  expect(await listCollabDrafts("ws")).toEqual([{ sourceGeneration: 1, roomId: options.roomId }]);
  await clearWorkspaceCollabStorage("ws");
  bind(2);
  expect(await listCollabDrafts("ws")).toEqual([]);
});
