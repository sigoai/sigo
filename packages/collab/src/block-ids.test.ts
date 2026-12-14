import type { AnyExtension, JSONContent } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { EditorState, Plugin, TextSelection } from "@tiptap/pm/state";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import {
  COLLAB_BLOCK_ID_ATTRIBUTE,
  COLLAB_BLOCK_NODE_TYPES,
  COLLAB_SCHEMA_VERSION,
  collectJsonBlockIds,
  collectYDocBlockIds,
  ensureYDocBlockIds,
  snapshotYDocBlockIdOwners,
} from "./block-ids.ts";
import {
  COLLAB_XML_FRAGMENT_NAME,
  createCollabExtensions,
  getCollabProseMirrorSchema,
  markdownToYjsState,
  yjsStateToMarkdown,
} from "./schema.ts";

function createUniqueIdPlugin(editable = true): Plugin {
  const extensions = createCollabExtensions();
  const uniqueIdExt = extensions.find((ext) => ext.name === "uniqueID");
  if (!uniqueIdExt) {
    throw new Error("Expected uniqueID extension in createCollabExtensions().");
  }
  const config = uniqueIdExt.config as {
    addProseMirrorPlugins?: (this: {
      options: Record<string, unknown>;
      storage: Record<string, unknown>;
      editor: {
        isEditable: boolean;
        isDestroyed: boolean;
        extensionManager: { extensions: AnyExtension[] };
      };
    }) => Plugin[];
  };
  const plugins = config.addProseMirrorPlugins?.call({
    options: uniqueIdExt.options as Record<string, unknown>,
    storage: { needsInitialIdGeneration: false },
    editor: {
      isEditable: editable,
      isDestroyed: false,
      extensionManager: { extensions },
    },
  });
  const plugin = plugins?.[0];
  if (!plugin) {
    throw new Error("Expected ProseMirror plugin from uniqueID extension.");
  }
  return plugin;
}

function docFromJson(json: JSONContent, editable = true): { state: EditorState; plugin: Plugin } {
  const schema = getCollabProseMirrorSchema();
  const plugin = createUniqueIdPlugin(editable);
  const state = EditorState.create({
    schema,
    doc: schema.nodeFromJSON(json),
    plugins: [plugin],
  });
  return { state, plugin };
}

function topBlockIds(state: EditorState): Array<string | null> {
  const ids: Array<string | null> = [];
  state.doc.forEach((child) => {
    ids.push((child.attrs[COLLAB_BLOCK_ID_ATTRIBUTE] as string | null | undefined) ?? null);
  });
  return ids;
}

describe("@sigo/collab blockId schema and editor plugin", () => {
  it("registers blockId on every block node type and excludes doc, text, and hardBreak", () => {
    expect(COLLAB_SCHEMA_VERSION).toBe(2);
    const schema = getCollabProseMirrorSchema();

    for (const nodeType of COLLAB_BLOCK_NODE_TYPES) {
      const spec = schema.nodes[nodeType];
      expect(spec, `missing node ${nodeType}`).toBeDefined();
      expect(
        spec?.spec.attrs?.[COLLAB_BLOCK_ID_ATTRIBUTE],
        `missing blockId on ${nodeType}`,
      ).toBeDefined();
    }

    for (const nonBlock of ["doc", "text", "hardBreak"]) {
      const spec = schema.nodes[nonBlock];
      expect(spec, `missing node ${nonBlock}`).toBeDefined();
      expect(spec?.spec.attrs?.[COLLAB_BLOCK_ID_ATTRIBUTE]).toBeUndefined();
    }
  });

  it("assigns unique non-empty blockIds to every block (including nested list items) in markdownToYjsState without changing markdown", () => {
    const markdown = [
      "# Title",
      "",
      "Intro paragraph",
      "",
      "- Bullet one",
      "- Bullet two",
      "",
      "- [ ] Todo one",
      "- [x] Todo two",
      "",
      "> Quote body",
    ].join("\n");

    const stateBytes = markdownToYjsState(markdown);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, stateBytes);
      const ids = collectYDocBlockIds(doc);
      // heading + intro paragraph + bulletList + 2*(listItem+paragraph) + taskList + 2*(taskItem+paragraph) + blockquote + paragraph = 14
      expect(ids.length).toBeGreaterThanOrEqual(14);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) {
        expect(id.trim().length).toBeGreaterThan(0);
      }

      const json = yXmlFragmentToProsemirrorJSON(
        doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME),
      ) as JSONContent;
      expect(collectJsonBlockIds(json)).toEqual(ids);
      expect(yjsStateToMarkdown(stateBytes)).toBe(markdown);
    } finally {
      doc.destroy();
    }
  });

  it("assigns blockIds on creation, preserves original blockId on middle/end/start split, and keeps IDs stable on merge", () => {
    const schema = getCollabProseMirrorSchema();
    let { state } = docFromJson({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "orig-1" },
          content: [{ type: "text", text: "HelloWorld" }],
        },
      ],
    });

    // 1. Split in the middle ("Hello|World"): original first block keeps "orig-1", new second gets fresh ID.
    state = state.apply(state.tr.split(6));
    const afterMiddleSplit = topBlockIds(state);
    expect(afterMiddleSplit).toHaveLength(2);
    expect(afterMiddleSplit[0]).toBe("orig-1");
    expect(afterMiddleSplit[1]).toBeTruthy();
    expect(afterMiddleSplit[1]).not.toBe("orig-1");
    const secondId = afterMiddleSplit[1]!;

    // 2. Split at end of second block ("World|"): second keeps secondId, new trailing empty block gets fresh ID.
    const endOfSecond = state.doc.content.size - 1;
    state = state.apply(state.tr.split(endOfSecond));
    const afterEndSplit = topBlockIds(state);
    expect(afterEndSplit).toEqual(["orig-1", secondId, expect.any(String)]);
    expect(new Set(afterEndSplit).size).toBe(3);

    // 3. Split at start of first block ("|Hello"): leading empty block gets fresh ID, "Hello" keeps "orig-1".
    state = state.apply(state.tr.split(1));
    const afterStartSplit = topBlockIds(state);
    expect(afterStartSplit).toHaveLength(4);
    expect(afterStartSplit[0]).not.toBe("orig-1");
    expect(afterStartSplit[1]).toBe("orig-1");
    expect(state.doc.child(1).textContent).toBe("Hello");
    expect(new Set(afterStartSplit).size).toBe(4);

    // 4. Merge "Hello" and "World" back together: surviving block keeps "orig-1".
    const boundaryBetweenHelloAndWorld = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize;
    state = state.apply(state.tr.join(boundaryBetweenHelloAndWorld));
    const afterMerge = topBlockIds(state);
    expect(afterMerge).toHaveLength(3);
    expect(afterMerge[1]).toBe("orig-1");
    expect(state.doc.child(1).textContent).toBe("HelloWorld");
    expect(new Set(afterMerge).size).toBe(3);

    // 5. Inserting a brand-new paragraph without blockId assigns a fresh unique ID.
    const paragraphType = schema.nodes.paragraph;
    if (!paragraphType) throw new Error("Expected paragraph node type.");
    const newPara = paragraphType.create(null, schema.text("Added"));
    state = state.apply(state.tr.insert(state.doc.content.size, newPara));
    const afterInsert = topBlockIds(state);
    expect(afterInsert).toHaveLength(4);
    expect(afterInsert[3]).toBeTruthy();
    expect(new Set(afterInsert).size).toBe(4);
  });

  it("regenerates blockIds on paste and programmatic block duplication while preserving original blockIds", () => {
    const schema = getCollabProseMirrorSchema();
    const { state: initialState, plugin } = docFromJson({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "keep-a" },
          content: [{ type: "text", text: "Alpha" }],
        },
        {
          type: "paragraph",
          attrs: { blockId: "keep-b" },
          content: [{ type: "text", text: "Beta" }],
        },
      ],
    });

    // 1. Copy & paste: transformPasted strips blockId after DOM paste event, then appendTransaction generates fresh ID.
    const handlePaste = plugin.props.handleDOMEvents?.paste;
    const transformPasted = plugin.props.transformPasted;
    expect(handlePaste).toBeDefined();
    expect(transformPasted).toBeDefined();
    handlePaste?.({} as never, {} as never);
    const copiedSlice = new Slice(Fragment.from(initialState.doc.child(0)), 0, 0);
    const transformed = transformPasted?.(copiedSlice, {} as never, false) ?? copiedSlice;
    expect(transformed.content.firstChild?.attrs[COLLAB_BLOCK_ID_ATTRIBUTE]).toBeNull();

    let state = initialState.apply(
      initialState.tr.replaceRange(
        initialState.doc.content.size,
        initialState.doc.content.size,
        transformed,
      ),
    );
    const afterPaste = topBlockIds(state);
    expect(afterPaste).toEqual(["keep-a", "keep-b", expect.any(String)]);
    expect(new Set(afterPaste).size).toBe(3);

    // 2. Programmatic duplicate inserted BEFORE the original ("keep-b"): original keeps "keep-b", duplicate gets fresh ID.
    const dupNode = schema.nodeFromJSON({
      type: "paragraph",
      attrs: { blockId: "keep-b" },
      content: [{ type: "text", text: "Beta copy" }],
    });
    state = state.apply(state.tr.insert(0, dupNode));
    const afterDup = topBlockIds(state);
    expect(afterDup).toHaveLength(4);
    expect(afterDup[0]).not.toBe("keep-b");
    expect(afterDup[1]).toBe("keep-a");
    expect(afterDup[2]).toBe("keep-b");
    expect(new Set(afterDup).size).toBe(4);
  });

  it("preserves leaf block (horizontalRule / image) blockIds when inserting a paragraph right after them", () => {
    const schema = getCollabProseMirrorSchema();
    let { state } = docFromJson({
      type: "doc",
      content: [
        { type: "horizontalRule", attrs: { blockId: "hr-1" } },
        { type: "image", attrs: { src: "https://example.com/a.png", blockId: "img-1" } },
      ],
    });

    const paragraphType = schema.nodes.paragraph;
    if (!paragraphType) throw new Error("Expected paragraph node type.");
    const newPara = paragraphType.create(null, schema.text("Caption"));
    state = state.apply(state.tr.insert(state.doc.content.size, newPara));
    const ids = topBlockIds(state);
    expect(ids[0]).toBe("hr-1");
    expect(ids[1]).toBe("img-1");
    expect(ids[2]).toBeTruthy();
    expect(new Set(ids).size).toBe(3);
  });

  it("never mutates a read-only editor on transactions", () => {
    const { state } = docFromJson(
      {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Guest view" }] }],
      },
      false,
    );
    const next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)));
    expect(topBlockIds(next)).toEqual([null]);
  });

  it("backfills missing blockIds and deduplicates collisions in Y.Doc while preserving existing owners and markdown", () => {
    const doc = new Y.Doc();
    try {
      const fragment = doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
      const p1 = new Y.XmlElement("paragraph");
      p1.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, "shared-id");
      p1.insert(0, [new Y.XmlText("Existing owner")]);
      const p2 = new Y.XmlElement("paragraph");
      p2.insert(0, [new Y.XmlText("Legacy missing id")]);
      fragment.insert(0, [p1, p2]);

      const preferredOwners = snapshotYDocBlockIdOwners(doc);

      // Simulate a concurrent client inserting a duplicate with the same blockId BEFORE the existing owner.
      const dup = new Y.XmlElement("paragraph");
      dup.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, "shared-id");
      dup.insert(0, [new Y.XmlText("Incoming duplicate")]);
      fragment.insert(0, [dup]);

      const markdownBefore = yjsStateToMarkdown(Y.encodeStateAsUpdate(doc));
      const fixup = ensureYDocBlockIds(doc, { preferredOwners });
      expect(fixup).not.toBeNull();

      // Existing owner kept "shared-id"; incoming duplicate and legacy block got fresh unique IDs.
      expect(p1.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE)).toBe("shared-id");
      expect(dup.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE)).not.toBe("shared-id");
      expect(p2.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE)).toBeTruthy();

      const ids = collectYDocBlockIds(doc);
      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(3);
      expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(doc))).toBe(markdownBefore);

      // Second pass is a no-op.
      expect(ensureYDocBlockIds(doc)).toBeNull();
    } finally {
      doc.destroy();
    }
  });
});
