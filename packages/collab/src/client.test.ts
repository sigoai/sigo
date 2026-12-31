import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  COLLAB_IDB_NAME,
  COLLAB_IDB_VERSION,
  clearAllCollabStorage,
  clearWorkspaceCollabStorage,
  createCollabBindingExtensions,
  createIndexedDbCollabPersistence,
  hasLocalCollabDocument,
  openCollabDocument,
  persistLocalCollabMarkdown,
  sanitizeCollabCaretColor,
} from "./client.ts";
import { formatTaskDescriptionRoomId } from "./schema.ts";

afterEach(async () => {
  await clearAllCollabStorage();
});

describe("@sigo/collab/client", () => {
  it("keeps a single WebSocket handshake while an editor reasserts online status", async () => {
    const connectWebSocket = vi.fn(() => new Promise<never>(() => {}));
    const session = openCollabDocument({
      workspaceId: "ws-connection",
      roomId: formatTaskDescriptionRoomId("task-connection"),
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      connectWebSocket,
      persistence: false,
    });
    try {
      await session.localReady;
      session.setOnline(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(connectWebSocket).toHaveBeenCalledTimes(1);
    } finally {
      await session.destroy();
    }
  });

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

  it("does not report a saved description when IndexedDB is unavailable", async () => {
    vi.stubGlobal("indexedDB", undefined);
    try {
      const roomId = formatTaskDescriptionRoomId("task-no-storage");
      expect(await persistLocalCollabMarkdown("ws-no-storage", roomId, "Draft")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not overwrite a local description when two initial writes race", async () => {
    const workspaceId = "ws-new-task-race";
    const roomId = formatTaskDescriptionRoomId("task-race");
    const writes = await Promise.all([
      persistLocalCollabMarkdown(workspaceId, roomId, "First"),
      persistLocalCollabMarkdown(workspaceId, roomId, "Second"),
    ]);
    expect(writes.filter(Boolean)).toHaveLength(1);
    const session = openCollabDocument({
      workspaceId,
      roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: false,
    });
    try {
      await session.localReady;
      expect(session.getMarkdown()).toBe(writes[0] ? "First" : "Second");
    } finally {
      await session.destroy();
    }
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

  it("sanitizes untrusted remote awareness colors against CSS injection and fails closed to var(--line-presence-1)", async () => {
    expect(sanitizeCollabCaretColor("#f0a")).toBe("#f0a");
    expect(sanitizeCollabCaretColor("#7C3AED")).toBe("#7C3AED");
    expect(sanitizeCollabCaretColor("var(--line-presence-2)")).toBe("var(--line-presence-2)");
    expect(sanitizeCollabCaretColor("var(--label-blue)")).toBe("var(--label-blue)");
    expect(sanitizeCollabCaretColor("var(--accent)")).toBe("var(--accent)");

    // Malicious CSS injection payloads must all fail closed.
    const maliciousPayloads: readonly unknown[] = [
      "red; background-image: url(https://evil.test/exfil)",
      "var(--label-violet); position: fixed; inset: 0",
      "expression(alert(1))",
      "var(--surface-canvas)",
      "#gggggg",
      "#12345",
      "rgb(255, 0, 0)",
      "",
      null,
      42,
      { toString: () => "#ffffff" },
    ];
    for (const payload of maliciousPayloads) {
      expect(sanitizeCollabCaretColor(payload)).toBe("var(--line-presence-1)");
    }

    // Verify default selectionRender on the CollaborationCaret extension uses sanitized output.
    const session = openCollabDocument({
      workspaceId: "ws-css-sec",
      roomId: formatTaskDescriptionRoomId("task-css-sec"),
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: false,
    });
    await session.localReady;
    const bindings = createCollabBindingExtensions({
      session,
      user: { name: "Attacker", color: "red; background: url(https://evil.test/x)" },
    });
    const caretExt = bindings.find((ext) => ext.name === "collaborationCaret");
    expect(caretExt).toBeDefined();
    const caretOptions = (
      caretExt as unknown as {
        readonly options: {
          readonly user: Record<string, unknown>;
          readonly selectionRender: (user: Record<string, unknown>) => Record<string, unknown>;
        };
      }
    ).options;
    expect(caretOptions.user["color"]).toBe("var(--line-presence-1)");
    const attrs = caretOptions.selectionRender({
      name: "Peer",
      color: "red; background-image: url(https://evil.test/leak)",
    });
    expect(attrs["style"]).toBe("--collab-caret-color: var(--line-presence-1)");
    await session.destroy();
  });

  it("validates IndexedDB records with Zod and fails closed by evicting corrupt entries", async () => {
    const persistence = createIndexedDbCollabPersistence();
    const workspaceId = "ws-corrupt-1";
    const roomId = formatTaskDescriptionRoomId("task-corrupt-1");
    const key = JSON.stringify([null, null, workspaceId, null, roomId]);

    // Initialize DB via normal save first, then overwrite with corrupt records directly.
    await persistence.save(workspaceId, roomId, new Uint8Array([1, 2, 3]));
    expect(await persistence.load(workspaceId, roomId)).toEqual(new Uint8Array([1, 2, 3]));

    const db = await openDB(COLLAB_IDB_NAME, COLLAB_IDB_VERSION);
    try {
      await db.put("documents", {
        key,
        workspaceId,
        roomId,
        state: "not-a-uint8array",
        updatedAt: Date.now(),
      });
    } finally {
      db.close();
    }

    // Corrupt record returns null without throwing and is evicted from IndexedDB.
    expect(await persistence.load(workspaceId, roomId)).toBeNull();
    const dbCheck = await openDB(COLLAB_IDB_NAME, COLLAB_IDB_VERSION);
    try {
      expect(await dbCheck.get("documents", key)).toBeUndefined();
    } finally {
      dbCheck.close();
    }
  });
});
