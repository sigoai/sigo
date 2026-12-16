import {
  COLLAB_BLOCK_ID_ATTRIBUTE,
  collectJsonBlockIds,
  createCollabExtensions,
  proseMirrorJsonToMarkdown,
} from "@sigo/collab/schema";
import { Editor, type JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";

import {
  DOCUMENT_TURN_INTO_IDS,
  DOCUMENT_TURN_INTO_ITEMS,
  canTurnBlockInto,
  deleteTopLevelBlock,
  duplicateTopLevelBlock,
  getBlockTurnIntoId,
  insertParagraphAfterBlock,
  moveTopLevelBlock,
  turnTopLevelBlockInto,
} from "./document-block-actions.ts";

function createTestEditor(content: JSONContent): Editor {
  return new Editor({
    extensions: createCollabExtensions(),
    content,
  });
}

function topBlocks(editor: Editor): Array<{
  readonly type: string;
  readonly blockId: string | null;
  readonly text: string;
}> {
  const result: Array<{
    readonly type: string;
    readonly blockId: string | null;
    readonly text: string;
  }> = [];
  editor.state.doc.forEach((child) => {
    const raw = child.attrs[COLLAB_BLOCK_ID_ATTRIBUTE];
    result.push({
      type: child.type.name,
      blockId: typeof raw === "string" ? raw : null,
      text: child.textContent,
    });
  });
  return result;
}

describe("document-block-actions", () => {
  it("reuses DOCUMENT_SLASH_ITEMS for the full 11-item Turn into block set", () => {
    expect(DOCUMENT_TURN_INTO_ITEMS.map((item) => item.id)).toEqual(DOCUMENT_TURN_INTO_IDS);
    expect(DOCUMENT_TURN_INTO_ITEMS).toHaveLength(11);
  });

  it("inserts a new empty paragraph right below the target block with a fresh unique blockId", () => {
    const editor = createTestEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "b-1" },
          content: [{ type: "text", text: "First" }],
        },
        {
          type: "paragraph",
          attrs: { blockId: "b-2" },
          content: [{ type: "text", text: "Second" }],
        },
      ],
    });
    try {
      expect(insertParagraphAfterBlock(editor, { blockId: "b-1" })).toBe(true);
      const blocks = topBlocks(editor);
      expect(blocks).toHaveLength(3);
      expect(blocks[0]).toEqual({ type: "paragraph", blockId: "b-1", text: "First" });
      expect(blocks[1]?.type).toBe("paragraph");
      expect(blocks[1]?.text).toBe("");
      expect(blocks[1]?.blockId).toBeTruthy();
      expect(blocks[1]?.blockId).not.toBe("b-1");
      expect(blocks[1]?.blockId).not.toBe("b-2");
      expect(blocks[2]).toEqual({ type: "paragraph", blockId: "b-2", text: "Second" });
    } finally {
      editor.destroy();
    }
  });

  it("reorders top-level blocks upward and downward while preserving blockId (including nested blocks)", () => {
    const editor = createTestEditor({
      type: "doc",
      content: [
        {
          type: "callout",
          attrs: { variant: "TIP", blockId: "callout-1" },
          content: [
            {
              type: "paragraph",
              attrs: { blockId: "callout-p-1" },
              content: [{ type: "text", text: "Tip body" }],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { blockId: "para-2" },
          content: [{ type: "text", text: "Middle" }],
        },
        {
          type: "toggle",
          attrs: { blockId: "toggle-3" },
          content: [
            { type: "toggleSummary", content: [{ type: "text", text: "Summary" }] },
            {
              type: "paragraph",
              attrs: { blockId: "toggle-p-3" },
              content: [{ type: "text", text: "Details" }],
            },
          ],
        },
      ],
    });
    try {
      // No-op drops adjacent to original index return false.
      expect(moveTopLevelBlock(editor, 0, 0)).toBe(false);
      expect(moveTopLevelBlock(editor, 0, 1)).toBe(false);

      // Move Callout (index 0) after Toggle (targetIndex 3).
      expect(moveTopLevelBlock(editor, 0, 3)).toBe(true);
      expect(topBlocks(editor).map((b) => b.blockId)).toEqual(["para-2", "toggle-3", "callout-1"]);
      expect(editor.state.doc.child(2).child(0).attrs[COLLAB_BLOCK_ID_ATTRIBUTE]).toBe(
        "callout-p-1",
      );

      // Move Toggle (now index 1) to the very top (targetIndex 0).
      expect(moveTopLevelBlock(editor, 1, 0)).toBe(true);
      expect(topBlocks(editor).map((b) => b.blockId)).toEqual(["toggle-3", "para-2", "callout-1"]);
      expect(editor.state.doc.child(0).child(1).attrs[COLLAB_BLOCK_ID_ATTRIBUTE]).toBe(
        "toggle-p-3",
      );
    } finally {
      editor.destroy();
    }
  });

  it("duplicates a block right below with brand-new unique blockIds for top-level and nested blocks", () => {
    const editor = createTestEditor({
      type: "doc",
      content: [
        {
          type: "callout",
          attrs: { variant: "WARNING", blockId: "orig-callout" },
          content: [
            {
              type: "paragraph",
              attrs: { blockId: "orig-inner" },
              content: [{ type: "text", text: "Watch out" }],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { blockId: "tail-para" },
          content: [{ type: "text", text: "After" }],
        },
      ],
    });
    try {
      expect(duplicateTopLevelBlock(editor, { blockId: "orig-callout" })).toBe(true);
      const blocks = topBlocks(editor);
      expect(blocks).toHaveLength(3);
      expect(blocks[0]?.blockId).toBe("orig-callout");
      expect(blocks[1]?.type).toBe("callout");
      expect(blocks[1]?.text).toBe("Watch out");
      expect(blocks[1]?.blockId).toBeTruthy();
      expect(blocks[1]?.blockId).not.toBe("orig-callout");
      expect(blocks[2]?.blockId).toBe("tail-para");

      const dupNode = editor.state.doc.child(1);
      expect(dupNode.attrs["variant"]).toBe("WARNING");
      expect(dupNode.child(0).attrs[COLLAB_BLOCK_ID_ATTRIBUTE]).toBeTruthy();
      expect(dupNode.child(0).attrs[COLLAB_BLOCK_ID_ATTRIBUTE]).not.toBe("orig-inner");

      // Every blockId in the entire document is strictly unique.
      const allIds = collectJsonBlockIds(editor.getJSON());
      expect(new Set(allIds).size).toBe(allIds.length);
    } finally {
      editor.destroy();
    }
  });

  it("deletes blocks cleanly and leaves a valid empty paragraph when deleting the last remaining block", () => {
    const editor = createTestEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "only-1" },
          content: [{ type: "text", text: "One" }],
        },
        {
          type: "paragraph",
          attrs: { blockId: "only-2" },
          content: [{ type: "text", text: "Two" }],
        },
      ],
    });
    try {
      expect(deleteTopLevelBlock(editor, { blockId: "only-1" })).toBe(true);
      expect(topBlocks(editor)).toEqual([{ type: "paragraph", blockId: "only-2", text: "Two" }]);

      expect(deleteTopLevelBlock(editor, { blockId: "only-2" })).toBe(true);
      const remaining = topBlocks(editor);
      expect(remaining).toHaveLength(1);
      expect(remaining[0]?.type).toBe("paragraph");
      expect(remaining[0]?.text).toBe("");
      expect(remaining[0]?.blockId).toBeTruthy();
      expect(remaining[0]?.blockId).not.toBe("only-2");
    } finally {
      editor.destroy();
    }
  });

  it("converts a block across the complete 11-type Turn into set without losing text", () => {
    const editor = createTestEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "turn-1" },
          content: [{ type: "text", text: "Keep this copy intact" }],
        },
      ],
    });
    try {
      const sequence = [
        "heading-1",
        "heading-2",
        "heading-3",
        "bullet-list",
        "ordered-list",
        "todo",
        "toggle",
        "quote",
        "callout",
        "code",
        "paragraph",
      ] as const;

      for (const target of sequence) {
        expect(turnTopLevelBlockInto(editor, { index: 0 }, target)).toBe(true);
        const node = editor.state.doc.child(0);
        expect(getBlockTurnIntoId(node)).toBe(target);
        expect(node.textContent).toContain("Keep this copy intact");
      }

      // Verify GFM markdown matches clean paragraph after full round-trip.
      expect(proseMirrorJsonToMarkdown(editor.getJSON())).toBe("Keep this copy intact");
    } finally {
      editor.destroy();
    }
  });

  it("preserves multiple items when converting between list types and flags non-convertible blocks", () => {
    const editor = createTestEditor({
      type: "doc",
      content: [
        {
          type: "bulletList",
          attrs: { blockId: "list-1" },
          content: [
            {
              type: "listItem",
              attrs: { blockId: "li-1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { blockId: "p-1" },
                  content: [{ type: "text", text: "Alpha" }],
                },
              ],
            },
            {
              type: "listItem",
              attrs: { blockId: "li-2" },
              content: [
                {
                  type: "paragraph",
                  attrs: { blockId: "p-2" },
                  content: [{ type: "text", text: "Beta" }],
                },
              ],
            },
          ],
        },
        {
          type: "horizontalRule",
          attrs: { blockId: "hr-1" },
        },
      ],
    });
    try {
      expect(canTurnBlockInto(editor.state.doc.child(0))).toBe(true);
      expect(canTurnBlockInto(editor.state.doc.child(1))).toBe(false);

      expect(turnTopLevelBlockInto(editor, { blockId: "list-1" }, "todo")).toBe(true);
      const taskList = editor.state.doc.child(0);
      expect(taskList.type.name).toBe("taskList");
      expect(taskList.childCount).toBe(2);
      expect(taskList.child(0).textContent).toBe("Alpha");
      expect(taskList.child(1).textContent).toBe("Beta");
      expect(proseMirrorJsonToMarkdown(editor.getJSON())).toContain("- [ ] Alpha\n- [ ] Beta");
    } finally {
      editor.destroy();
    }
  });
});
