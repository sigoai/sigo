import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";

import {
  clearAllCollabStorage,
  clearWorkspaceCollabStorage,
  createCollabBindingExtensions,
  hasLocalCollabDocument,
  openCollabDocument,
  persistLocalCollabMarkdown,
} from "./client.ts";
import { formatTaskDescriptionRoomId } from "./schema.ts";

afterEach(async () => {
  await clearAllCollabStorage();
});

describe("@sigo/collab/client", () => {
  it("persists local offline Yjs edits in IndexedDB, restores them on reopen, and clears on workspace revocation", async () => {
    const workspaceId = "ws-offline-1";
    const roomId = formatTaskDescriptionRoomId("task-offline-1");

    const session1 = openCollabDocument({
      workspaceId,
      roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: false,
      user: { name: "Alice", color: "#3b82f6" },
    });

    await session1.localReady;
    expect(session1.getStatus()).toBe("offline");
    expect(session1.getMarkdown()).toBe("");

    session1.appendParagraph("Offline paragraph one");
    session1.appendParagraph("Offline paragraph two");
    expect(session1.getMarkdown()).toContain("Offline paragraph one");
    expect(session1.getMarkdown()).toContain("Offline paragraph two");

    await session1.flushPersistence();
    await session1.destroy();

    // Reopen fresh session offline -> restores persisted Yjs state from IndexedDB.
    const session2 = openCollabDocument({
      workspaceId,
      roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: false,
    });
    await session2.localReady;
    expect(session2.getMarkdown()).toContain("Offline paragraph one");
    expect(session2.getMarkdown()).toContain("Offline paragraph two");
    await session2.destroy();

    // Clearing workspace storage removes persisted Yjs documents for that Workspace.
    await clearWorkspaceCollabStorage(workspaceId);

    const session3 = openCollabDocument({
      workspaceId,
      roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: false,
    });
    await session3.localReady;
    expect(session3.getMarkdown()).toBe("");
    await session3.destroy();
  });

  it("supports local-only undo/redo and awareness user/cursor state without exposing Yjs imports", async () => {
    const session = openCollabDocument({
      workspaceId: "ws-undo-1",
      roomId: formatTaskDescriptionRoomId("task-undo-1"),
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: false,
      user: { name: "Mei", color: "#10b981" },
    });
    await session.localReady;

    session.appendParagraph("First local line");
    expect(session.getMarkdown()).toBe("First local line");
    expect(session.canUndo()).toBe(true);

    expect(session.undo()).toBe(true);
    expect(session.getMarkdown()).toBe("");
    expect(session.canRedo()).toBe(true);

    expect(session.redo()).toBe(true);
    expect(session.getMarkdown()).toBe("First local line");

    session.setLocalSelection({ anchor: 2, head: 7 });
    expect(session.awareness).toBeDefined();
    expect(session.caretProvider.awareness).toBe(session.awareness);

    await session.destroy();
  });

  it("seeds local Yjs state for client-created New Tasks, reports IndexedDB cache presence, and builds Tiptap binding extensions", async () => {
    const workspaceId = "ws-new-task-1";
    const roomId = formatTaskDescriptionRoomId("task-new-1");

    expect(await hasLocalCollabDocument(workspaceId, roomId)).toBe(false);

    await persistLocalCollabMarkdown(
      workspaceId,
      roomId,
      "Initial overview\n\n- [ ] Verify Safari\n- [x] Verify Chrome",
    );

    expect(await hasLocalCollabDocument(workspaceId, roomId)).toBe(true);

    const session = openCollabDocument({
      workspaceId,
      roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: false,
      user: { name: "Leen", color: "var(--label-violet)" },
    });
    await session.localReady;

    expect(session.getMarkdown()).toContain("Initial overview");
    expect(session.getMarkdown()).toContain("- [ ] Verify Safari");
    expect(session.getMarkdown()).toContain("- [x] Verify Chrome");

    const bindings = createCollabBindingExtensions({
      session,
      user: { name: "Leen", color: "var(--label-violet)" },
    });
    expect(bindings.map((ext) => ext.name)).toEqual(["collaboration", "collaborationCaret"]);

    await session.destroy();
    await clearWorkspaceCollabStorage(workspaceId);
    expect(await hasLocalCollabDocument(workspaceId, roomId)).toBe(false);
  });
});
