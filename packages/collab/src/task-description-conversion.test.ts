import { initProseMirrorDoc } from "@tiptap/y-tiptap";
import { toBase64 } from "lib0/buffer";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import {
  COLLAB_XML_FRAGMENT_NAME,
  getCollabProseMirrorSchema,
  markdownToYjsState,
  yjsStateToMarkdown,
} from "./schema.ts";
import {
  buildDescriptionConversion,
  buildDescriptionConversionUndo,
} from "./task-description-conversion.ts";
import { readTaskDescriptionSelection } from "./task-description-selection.ts";

describe("Task description conversion", () => {
  it("replaces only selected checklist items and restores their exact rich content", () => {
    const yDoc = new Y.Doc();
    try {
      Y.applyUpdate(
        yDoc,
        markdownToYjsState("- [ ] Keep this\n- [x] **Selected**\n- [ ] Keep that"),
      );
      const node = () =>
        initProseMirrorDoc(
          yDoc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME),
          getCollabProseMirrorSchema(),
        ).doc;
      const before = node();
      let start = 0;
      before.descendants((block, pos) => {
        if (block.isTextblock && block.textContent === "Selected") start = pos + 1;
      });
      const entries = readTaskDescriptionSelection(before, start, start + "Selected".length, yDoc);
      expect(entries).toHaveLength(1);
      const forward = buildDescriptionConversion(
        yDoc,
        entries.map(({ source }) => source),
        [{ id: "task", title: "Selected" }],
        "operation",
      );
      expect(forward).not.toBeNull();
      if (!forward) return;
      Y.applyUpdate(yDoc, forward.update);
      expect(node().firstChild?.child(0).type.name).toBe("taskItem");
      expect(node().firstChild?.child(1).attrs["converted"]).toBe(true);
      expect(node().firstChild?.child(1).firstChild?.firstChild?.attrs["targetId"]).toBe("task");
      expect(node().firstChild?.child(2).type.name).toBe("taskItem");
      const markdown = yjsStateToMarkdown(Y.encodeStateAsUpdate(yDoc));
      expect(markdown).toContain("- [ ] Keep this");
      expect(markdown).toContain("- [Selected](sigo://task/task)");
      expect(markdown).toContain("- [ ] Keep that");
      const undo = buildDescriptionConversionUndo(yDoc, forward.targets, "operation");
      expect(undo).not.toBeNull();
      if (undo) Y.applyUpdate(yDoc, undo.update);
      expect(node().toJSON()).toEqual(before.toJSON());
    } finally {
      yDoc.destroy();
    }
  });
});

describe("rich range conversion", () => {
  it("changes only the exact selected text and refuses an inverse after its mention is removed", () => {
    const yDoc = new Y.Doc();
    try {
      Y.applyUpdate(yDoc, markdownToYjsState("Ahead **select me** behind"));
      const fragment = yDoc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
      const schema = getCollabProseMirrorSchema();
      const before = initProseMirrorDoc(fragment, schema).doc;
      const entries = readTaskDescriptionSelection(before, 7, 16, yDoc);
      const operation = "partial";
      const forward = buildDescriptionConversion(
        yDoc,
        entries.map(({ source }) => source),
        [{ id: "item", title: "select me" }],
        operation,
      );
      expect(forward).not.toBeNull();
      if (!forward) return;
      Y.applyUpdate(yDoc, forward.update);
      const updated = initProseMirrorDoc(fragment, schema).doc.firstChild;
      expect(updated?.firstChild?.text).toBe("Ahead ");
      expect(updated?.lastChild?.text).toBe(" behind");
      const paragraph = fragment.get(0);
      expect(paragraph).toBeInstanceOf(Y.XmlElement);
      if (!(paragraph instanceof Y.XmlElement)) return;
      const laterText = paragraph.get(2);
      if (!(laterText instanceof Y.XmlText)) throw new Error("Expected text after the mention.");
      laterText.insert(laterText.length, " and later");
      const reverse = buildDescriptionConversionUndo(yDoc, forward.targets, operation);
      expect(reverse).not.toBeNull();
      paragraph.delete(1, 1);
      expect(buildDescriptionConversionUndo(yDoc, forward.targets, operation)).toBeNull();
    } finally {
      yDoc.destroy();
    }
  });
});

it("does not replace matching text when both captured Yjs anchors point to missing content", () => {
  const source = new Y.Doc();
  const target = new Y.Doc();
  try {
    Y.applyUpdate(target, markdownToYjsState("This text still happens to match"));
    const doc = initProseMirrorDoc(
      target.getXmlFragment(COLLAB_XML_FRAGMENT_NAME),
      getCollabProseMirrorSchema(),
    ).doc;
    const [selection] = readTaskDescriptionSelection(doc, 1, 10);
    if (!selection) throw new Error("Expected a selection");
    const text = source.getText("deleted");
    text.insert(0, "This text");
    const encode = (index: number) =>
      toBase64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index)));
    const entry = { ...selection.source, startAnchor: encode(0), endAnchor: encode(9) };
    expect(
      buildDescriptionConversion(
        target,
        [entry],
        [{ id: "task", title: "This text" }],
        "operation",
      ),
    ).toBeNull();
  } finally {
    source.destroy();
    target.destroy();
  }
});
