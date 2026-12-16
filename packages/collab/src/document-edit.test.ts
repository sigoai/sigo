import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import { COLLAB_BLOCK_ID_ATTRIBUTE, collectYDocBlockIds } from "./block-ids.ts";
import { buildDocumentBlockUpdate, documentEditorMarkdown } from "./document-edit.ts";
import { COLLAB_XML_FRAGMENT_NAME, markdownToYjsState, yjsStateToMarkdown } from "./schema.ts";

function open(markdown: string): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, markdownToYjsState(markdown));
  return doc;
}

function textBlock(doc: Y.Doc, index: number): Y.XmlText {
  const node = doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).get(index);
  if (!(node instanceof Y.XmlElement)) throw new Error("Expected a block.");
  const text = node.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("Expected text.");
  return text;
}

describe("detached Document edits", () => {
  it("applies a Markdown edit without replacing a concurrent edit to a different block", () => {
    const doc = open("Alpha\n\nBeta");
    const base = Y.encodeStateAsUpdate(doc);
    textBlock(doc, 1).insert(0, "Live ");
    const result = buildDocumentBlockUpdate(doc, base, "Draft Alpha\n\nBeta", []);
    expect(result.kind).toBe("updated");
    if (result.kind !== "updated") return;
    Y.applyUpdate(doc, result.update);
    expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(doc))).toBe("Draft Alpha\n\nLive Beta");
  });

  it("preserves a block whose attributes Markdown cannot express", () => {
    const doc = open("Alpha\n\nBeta");
    const fragment = doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const opaque = new Y.XmlElement("heading");
    opaque.setAttribute("level", "2");
    opaque.setAttribute("unsupported", "opaque");
    opaque.insert(0, [new Y.XmlText("Private formatting")]);
    fragment.insert(1, [opaque]);

    const base = Y.encodeStateAsUpdate(doc);
    expect(documentEditorMarkdown(doc)).toBe("Alpha\n\nBeta");
    const result = buildDocumentBlockUpdate(doc, base, "Alpha\n\nInserted\n\nChanged Beta", []);
    expect(result.kind).toBe("updated");
    if (result.kind !== "updated") return;
    Y.applyUpdate(doc, result.update);
    expect(fragment.get(1)).toBe(opaque);
    expect(opaque.getAttribute("unsupported")).toBe("opaque");
    expect(documentEditorMarkdown(doc)).toBe("Alpha\n\nInserted\n\nChanged Beta");
  });

  it("restores a changed block only after a choice against the displayed concurrent version", () => {
    const doc = open("Alpha\n\nBeta");
    const base = Y.encodeStateAsUpdate(doc);
    textBlock(doc, 0).insert(0, "Live ");
    const submission = "Draft Alpha\n\nDraft Beta";
    const first = buildDocumentBlockUpdate(doc, base, submission, []);
    expect(first.kind).toBe("conflict");
    if (first.kind !== "conflict") return;
    const [conflict] = first.conflicts;
    if (!conflict) throw new Error("Expected a conflict.");
    textBlock(doc, 0).insert(0, "Another ");
    const stale = buildDocumentBlockUpdate(doc, base, submission, [
      { ...conflict, choice: "mine" },
    ]);
    expect(stale.kind).toBe("conflict");
    if (stale.kind !== "conflict") return;
    const [updated] = stale.conflicts;
    if (!updated) throw new Error("Expected a refreshed conflict.");
    const result = buildDocumentBlockUpdate(doc, base, submission, [
      { ...updated, choice: "theirs" },
    ]);
    expect(result.kind).toBe("updated");
    if (result.kind !== "updated") return;
    Y.applyUpdate(doc, result.update);
    expect(documentEditorMarkdown(doc)).toBe("Another Live Alpha\n\nDraft Beta");
  });

  it("addresses blocks by blockId even when Yjs item clocks differ, preserves blockIds on in-place edits, and assigns fresh unique blockIds on inserts", () => {
    const baseDoc = new Y.Doc();
    baseDoc.clientID = 101;
    const liveDoc = new Y.Doc();
    liveDoc.clientID = 909;
    try {
      const makeParagraph = (blockId: string, text: string) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, blockId);
        p.insert(0, [new Y.XmlText(text)]);
        return p;
      };

      // Base snapshot has blocks "blk-a" and "blk-b" created under clientID 101.
      baseDoc
        .getXmlFragment(COLLAB_XML_FRAGMENT_NAME)
        .insert(0, [makeParagraph("blk-a", "Alpha"), makeParagraph("blk-b", "Beta")]);
      const base = Y.encodeStateAsUpdate(baseDoc);

      // Live doc has completely different Yjs clientID/clocks AND reordered/edited "blk-a",
      // while keeping the exact same blockIds ("blk-b" moved before "blk-a" and "blk-a" edited).
      liveDoc
        .getXmlFragment(COLLAB_XML_FRAGMENT_NAME)
        .insert(0, [makeParagraph("blk-b", "Beta"), makeParagraph("blk-a", "Live Alpha")]);

      // 1. Editing "blk-b" (untouched) and inserting a new block succeeds without conflict,
      //    preserving "blk-b" and "blk-a" blockIds and giving the new block a fresh unique blockId.
      const cleanEdit = buildDocumentBlockUpdate(
        liveDoc,
        base,
        "Alpha\n\nUpdated Beta\n\nGamma",
        [],
      );
      expect(cleanEdit.kind).toBe("updated");
      if (cleanEdit.kind !== "updated") return;
      Y.applyUpdate(liveDoc, cleanEdit.update);

      const liveIds = collectYDocBlockIds(liveDoc);
      expect(liveIds).toHaveLength(3);
      expect(new Set(liveIds).size).toBe(3);
      expect(liveIds).toContain("blk-a");
      expect(liveIds).toContain("blk-b");
      expect(documentEditorMarkdown(liveDoc)).toContain("Updated Beta");
      expect(documentEditorMarkdown(liveDoc)).toContain("Live Alpha");
      expect(documentEditorMarkdown(liveDoc)).toContain("Gamma");

      // 2. Editing "blk-a" (which changed on liveDoc under a different clientID/clock) MUST conflict!
      const conflictEdit = buildDocumentBlockUpdate(liveDoc, base, "Draft Alpha\n\nBeta", []);
      expect(conflictEdit.kind).toBe("conflict");
      if (conflictEdit.kind !== "conflict") return;
      expect(conflictEdit.conflicts[0]).toMatchObject({
        mine: "Draft Alpha",
        theirs: "Live Alpha",
      });

      // 3. Choosing "mine" updates "blk-a" in-place and preserves "blk-a".
      const [firstConflict] = conflictEdit.conflicts;
      if (!firstConflict) throw new Error("Expected a conflict.");
      const resolved = buildDocumentBlockUpdate(liveDoc, base, "Draft Alpha\n\nBeta", [
        { ...firstConflict, choice: "mine" },
      ]);
      expect(resolved.kind).toBe("updated");
      if (resolved.kind !== "updated") return;
      Y.applyUpdate(liveDoc, resolved.update);
      expect(collectYDocBlockIds(liveDoc)).toContain("blk-a");
      expect(documentEditorMarkdown(liveDoc)).toContain("Draft Alpha");
    } finally {
      baseDoc.destroy();
      liveDoc.destroy();
    }
  });
});
