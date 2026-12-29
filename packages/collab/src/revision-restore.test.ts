import { Transform } from "@tiptap/pm/transform";
import { initProseMirrorDoc } from "@tiptap/y-tiptap";
import { expect, it } from "vitest";
import * as Y from "yjs";

import { buildRevisionUpdate } from "./revision-update.ts";
import {
  COLLAB_XML_FRAGMENT_NAME,
  getCollabProseMirrorSchema,
  markdownToYjsState,
} from "./schema.ts";
import { yDocReadTitle } from "./title-fragment.ts";

it("keeps B and C edits and cursors when moving A after C", () => {
  const scratch = new Y.Doc();
  const peer = new Y.Doc();
  try {
    const state = markdownToYjsState("Alpha\n\nBeta\n\nCharlie\n\nDelta");
    Y.applyUpdate(scratch, state);
    Y.applyUpdate(peer, state);

    const schema = getCollabProseMirrorSchema();
    const fragment = scratch.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const { doc } = initProseMirrorDoc(fragment, schema);
    const ids = doc.children.map((node) => node.attrs["blockId"]);
    expect(ids).toEqual(Array.from({ length: 4 }, () => expect.any(String)));
    expect(new Set(ids).size).toBe(4);
    const reordered = [1, 2, 0, 3].map((index) => doc.child(index));
    const target = schema.nodeFromJSON({
      type: "doc",
      content: reordered.map((node) => node.toJSON()),
    });
    target.check();
    const { update } = buildRevisionUpdate(scratch, { body: target.toJSON(), title: null });
    Y.applyUpdate(scratch, update);
    expect(initProseMirrorDoc(fragment, schema).doc.toJSON()).toEqual(target.toJSON());

    const live = peer.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const cursors = [1, 2].map((index) => {
      const text = nestedText(live, [index]);
      const cursor = Y.createRelativePositionFromTypeIndex(text, 1);
      text.insert(2, index === 1 ? "!" : "?");
      return cursor;
    });
    Y.applyUpdate(peer, update);
    const merged = initProseMirrorDoc(live, schema).doc;
    expect(merged.children.map((node) => node.attrs["blockId"])).toEqual(
      target.children.map((node) => node.attrs["blockId"]),
    );

    expect(merged.children.map((node) => node.textContent)).toEqual([
      "Be!ta",
      "Ch?arlie",
      "Alpha",
      "Delta",
    ]);
    cursors.forEach((cursor, index) => {
      const position = Y.createAbsolutePositionFromRelativePosition(cursor, peer);
      expect(position?.type === nestedText(live, [index])).toBe(true);
      expect(position?.index).toBe(1);
    });
  } finally {
    scratch.destroy();
    peer.destroy();
  }
});

it.each([
  { type: "table", markdown: "| Header |\n| --- |\n| Beta |", path: [1, 1, 0, 0] },
  { type: "bulletList", markdown: "- Outer\n  - Beta", path: [1, 0, 1, 0, 0] },
])(
  "keeps the cursor and concurrent text inside an unchanged $type when restoring a sibling",
  ({ type, markdown, path }) => {
    const scratch = new Y.Doc();
    const peer = new Y.Doc();
    try {
      const state = markdownToYjsState("Alpha\n\n" + markdown);
      Y.applyUpdate(scratch, state);
      Y.applyUpdate(peer, state);

      const schema = getCollabProseMirrorSchema();
      const fragment = scratch.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
      const { doc } = initProseMirrorDoc(fragment, schema);
      expect(doc.child(1).type.name).toBe(type);
      expect(doc.child(1).attrs["blockId"]).toEqual(expect.any(String));
      const target = new Transform(doc).replaceWith(1, 6, schema.text("Earlier")).doc;
      target.check();
      const { update } = buildRevisionUpdate(scratch, { body: target.toJSON(), title: null });
      Y.applyUpdate(scratch, update);
      expect(initProseMirrorDoc(fragment, schema).doc.toJSON()).toEqual(target.toJSON());

      const live = peer.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
      const text = nestedText(live, path);
      expect(text.toString()).toBe("Beta");
      const cursor = Y.createRelativePositionFromTypeIndex(text, 1);
      text.insert(2, "!");
      Y.applyUpdate(peer, update);
      const position = Y.createAbsolutePositionFromRelativePosition(cursor, peer);
      expect(position?.type === nestedText(live, path)).toBe(true);
      expect(position?.index).toBe(1);
      expect(nestedText(live, path).toString()).toBe("Be!ta");
      const merged = initProseMirrorDoc(live, schema).doc;
      expect(merged.child(0).textContent).toBe("Earlier");
      expect(merged.child(1).attrs["blockId"]).toBe(doc.child(1).attrs["blockId"]);
    } finally {
      scratch.destroy();
      peer.destroy();
    }
  },
);

function nestedText(root: Y.XmlFragment, path: number[]) {
  let node = root;
  for (const index of path) {
    const child = node.get(index);
    if (!(child instanceof Y.XmlElement)) throw new Error("Expected a nested element.");
    node = child;
  }
  const text = node.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("Expected nested text.");
  return text;
}

it("restores the title and rebuilds a retyped block while preserving the only stationary paragraph", () => {
  const live = new Y.Doc();
  try {
    Y.applyUpdate(live, markdownToYjsState("Alpha\n\nBeta\n\nCharlie"));
    const fragment = live.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const schema = getCollabProseMirrorSchema();
    const { doc } = initProseMirrorDoc(fragment, schema);
    const stationary = nestedText(fragment, [1]);
    const target = {
      title: "Earlier",
      body: {
        type: "doc",
        content: [
          doc.child(1).toJSON(),
          { ...doc.child(2).toJSON(), type: "heading" },
          { type: "paragraph", attrs: { blockId: "added" } },
        ],
      },
    };
    const result = buildRevisionUpdate(live, target);
    expect(result.changed).toBe(true);
    expect(yDocReadTitle(live)).toBe("");
    Y.applyUpdate(live, result.update);
    expect(yDocReadTitle(live)).toBe("Earlier");
    expect(nestedText(fragment, [0]) === stationary).toBe(true);
    expect(initProseMirrorDoc(fragment, schema).doc.eq(schema.nodeFromJSON(target.body))).toBe(
      true,
    );
    expect(buildRevisionUpdate(live, target).changed).toBe(false);
  } finally {
    live.destroy();
  }
});
