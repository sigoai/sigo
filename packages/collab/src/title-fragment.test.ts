import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { isMisresolvedAfterStructuralChange } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import { openCollabDocument, sanitizeCollabCaretColor } from "./client.ts";
import { COLLAB_XML_FRAGMENT_NAME, getCollabProseMirrorSchema } from "./schema.ts";
import { CollabRoomStorage, yDocToMarkdown } from "./server.ts";
import {
  COLLAB_TITLE_FRAGMENT_NAME,
  deriveCollabBodyStats,
  yDocReadTitle,
  yDocSeedTitle,
  yDocSetTitle,
} from "./title-fragment.ts";

describe("Collaborative title fragment, seeding, dual-fragment undo, and presence tokens (ADR-0069)", () => {
  it("merges concurrent title edits on the top-level title fragment without losing characters", () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    try {
      const seed = yDocSeedTitle(docA, "Runbook");
      expect(seed).not.toBeNull();
      Y.applyUpdate(docB, seed!);

      // Client A prepends "Checkout ", Client B appends " v2" concurrently.
      const textA = (docA.getXmlFragment(COLLAB_TITLE_FRAGMENT_NAME).get(0) as Y.XmlElement).get(
        0,
      ) as Y.XmlText;
      const textB = (docB.getXmlFragment(COLLAB_TITLE_FRAGMENT_NAME).get(0) as Y.XmlElement).get(
        0,
      ) as Y.XmlText;
      textA.insert(0, "Checkout ");
      textB.insert(textB.length, " v2");

      const updateA = Y.encodeStateAsUpdate(docA, Y.encodeStateVector(docB));
      const updateB = Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA));
      Y.applyUpdate(docA, updateB);
      Y.applyUpdate(docB, updateA);

      expect(yDocReadTitle(docA)).toBe("Checkout Runbook v2");
      expect(yDocReadTitle(docB)).toBe("Checkout Runbook v2");
    } finally {
      docA.destroy();
      docB.destroy();
    }
  });

  it("seeds initial Document title once in CollabRoomStorage and does not overwrite subsequent edits", () => {
    const store = openNodeSqliteStore(":memory:");
    const storage = new CollabRoomStorage(store);
    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();
    try {
      const seeded = storage.seedOnce(doc1, { title: "Field guide", markdown: null }, 1_000, null);
      expect(seeded).toBe(true);
      expect(yDocReadTitle(doc1)).toBe("Field guide");

      // Second seed attempt must be ignored.
      expect(storage.seedOnce(doc1, { title: "Overwritten", markdown: null }, 2_000, null)).toBe(
        false,
      );

      // Cold reload restores the seeded title.
      const loaded = storage.loadIntoDoc(doc2);
      expect(loaded.hasPersistedState).toBe(true);
      expect(loaded.seeded).toBe(true);
      expect(yDocReadTitle(doc2)).toBe("Field guide");
    } finally {
      doc1.destroy();
      doc2.destroy();
      store.close();
    }
  });

  it("tracks both title and default body fragments in the client local UndoManager", async () => {
    const session = openCollabDocument({
      workspaceId: "ws-1",
      roomId: "document-body:019b0000-0000-7000-8000-abcdef012345",
      serviceOrigin: "https://api.example.test",
      getToken: () => "tok",
      online: false,
      persistence: false,
      extraUndoFields: [COLLAB_TITLE_FRAGMENT_NAME],
    });
    try {
      await session.localReady;
      session.setTitle("Initial title");
      session.undoManager.stopCapturing();
      session.appendParagraph("Body line");
      session.undoManager.stopCapturing();

      expect(session.getTitle()).toBe("Initial title");
      expect(session.getMarkdown()).toBe("Body line");

      // First undo reverts body edit, keeping title intact.
      expect(session.undo()).toBe(true);
      expect(session.getMarkdown()).toBe("");
      expect(session.getTitle()).toBe("Initial title");

      // Second undo reverts title edit.
      expect(session.undo()).toBe(true);
      expect(session.getTitle()).toBe("");

      // Redo restores title, then body.
      expect(session.redo()).toBe(true);
      expect(session.getTitle()).toBe("Initial title");
      expect(session.redo()).toBe(true);
      expect(session.getMarkdown()).toBe("Body line");

      // Verify stats derivation helper.
      const stats = deriveCollabBodyStats(
        session.document,
        session.getMarkdown(),
        COLLAB_XML_FRAGMENT_NAME,
      );
      expect(stats).toEqual({ plainText: "Body line", blockCount: 1, wordCount: 2 });
    } finally {
      await session.destroy();
    }
  });

  it("sanitizes line-presence-1..4 tokens and rejects arbitrary CSS", () => {
    expect(sanitizeCollabCaretColor("var(--line-presence-1)")).toBe("var(--line-presence-1)");
    expect(sanitizeCollabCaretColor("var(--line-presence-2)")).toBe("var(--line-presence-2)");
    expect(sanitizeCollabCaretColor("var(--line-presence-3)")).toBe("var(--line-presence-3)");
    expect(sanitizeCollabCaretColor("var(--line-presence-4)")).toBe("var(--line-presence-4)");
    expect(sanitizeCollabCaretColor("var(--line-presence-5)")).toBe("var(--line-presence-1)");
    expect(sanitizeCollabCaretColor("url(javascript:alert(1))")).toBe("var(--line-presence-1)");
  });

  it("collapses newlines when setting and reading title", () => {
    const doc = new Y.Doc();
    try {
      yDocSetTitle(doc, "First line\nSecond line");
      expect(yDocReadTitle(doc)).toBe("First line Second line");
    } finally {
      doc.destroy();
    }
  });

  it("preserves paragraphs with trailing whitespace in yDocToMarkdown snapshots", () => {
    const doc = new Y.Doc();
    try {
      const fragment = doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
      const p1 = new Y.XmlElement("paragraph");
      p1.insert(0, [new Y.XmlText("First line ")]);
      const p2 = new Y.XmlElement("paragraph");
      p2.insert(0, [new Y.XmlText("Second line")]);
      fragment.insert(0, [p1, p2]);
      expect(yDocToMarkdown(doc)).toContain("First line");
      expect(yDocToMarkdown(doc)).toContain("Second line");
    } finally {
      doc.destroy();
    }
  });

  it("keeps Yjs relative selection inside the same blockId paragraph during concurrent same-block edits", () => {
    const schema = getCollabProseMirrorSchema();
    const oldDoc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "019b0000-0000-7000-8000-000000000001" },
          content: [{ type: "text", text: "Hello world" }],
        },
      ],
    });
    const newDoc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "019b0000-0000-7000-8000-000000000001" },
          content: [{ type: "text", text: "PREFIX Hello world" }],
        },
      ],
    });
    // Remote peer inserted 7 chars at start; local caret mapped from 12 -> 19 inside the same blockId.
    expect(isMisresolvedAfterStructuralChange(oldDoc, newDoc, 12, 19)).toBe(false);
  });
});
