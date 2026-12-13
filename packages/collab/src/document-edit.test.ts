import { describe, expect, it } from "vitest";
import * as Y from "yjs";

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
});
