import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import {
  docToBotMarkdown,
  ensureJsonBlockIds,
  markdownToProseMirrorJson,
  markdownToYjsState,
  proseMirrorJsonToMarkdown,
  yDocToBotMarkdown,
  yjsStateToBotMarkdown,
} from "./schema.ts";

describe("Bot-facing Markdown generator (SIGO-795, ADR-0069)", () => {
  it("prepends <!-- block:<blockId> --> before each top-level block across all block types", () => {
    const source = [
      "# Runbook",
      "",
      "Intro paragraph.",
      "",
      "> [!WARNING]",
      "> Check staging first.",
      "",
      "<details>",
      "<summary>Details</summary>",
      "",
      "Hidden note.",
      "</details>",
      "",
      "| Area | Owner |",
      "| --- | --- |",
      "| Checkout | Mei |",
      "",
      "---",
    ].join("\n");

    const json = ensureJsonBlockIds(markdownToProseMirrorJson(source));
    const blocks = json.content ?? [];
    expect(blocks.length).toBe(6);

    const botMd = docToBotMarkdown(json);
    for (const block of blocks) {
      const id = block.attrs?.["blockId"];
      expect(typeof id).toBe("string");
      expect(botMd).toContain(`<!-- block:${String(id)} -->`);
    }

    // Verify exact ordering and pairing of comment + block markdown.
    const headingId = String(blocks[0]?.attrs?.["blockId"]);
    const calloutId = String(blocks[2]?.attrs?.["blockId"]);
    const toggleId = String(blocks[3]?.attrs?.["blockId"]);
    const tableId = String(blocks[4]?.attrs?.["blockId"]);
    const hrId = String(blocks[5]?.attrs?.["blockId"]);
    expect(botMd).toContain(`<!-- block:${headingId} -->\n# Runbook`);
    expect(botMd).toContain(`<!-- block:${calloutId} -->\n> [!WARNING]\n> Check staging first.`);
    expect(botMd).toContain(`<!-- block:${toggleId} -->\n<details>\n<summary>Details</summary>`);
    expect(botMd).toContain(`<!-- block:${tableId} -->\n| Area`);
    expect(botMd).toContain(`<!-- block:${hrId} -->\n---`);

    // Parsing Bot markdown back skips the HTML block-id comments cleanly without corrupting content.
    const reparsed = proseMirrorJsonToMarkdown(markdownToProseMirrorJson(botMd));
    expect(reparsed).not.toContain("<!-- block:");
    expect(reparsed).toContain("# Runbook");
    expect(reparsed).toContain("> [!WARNING]");
    expect(reparsed).toContain("<summary>Details</summary>");
    expect(reparsed).toContain("Checkout");
  });

  it("generates matching Bot markdown from Y.Doc and encoded Yjs state", () => {
    const state = markdownToYjsState("## Section\n\nBody text.");
    const ydoc = new Y.Doc();
    try {
      Y.applyUpdate(ydoc, state);
      const fromDoc = yDocToBotMarkdown(ydoc);
      const fromState = yjsStateToBotMarkdown(state);
      expect(fromDoc).toBe(fromState);
      expect(fromDoc).toMatch(
        /^<!-- block:[0-9a-f-]+ -->\n## Section\n\n<!-- block:[0-9a-f-]+ -->\nBody text\.$/,
      );
    } finally {
      ydoc.destroy();
    }
  });

  it("returns empty string for empty documents", () => {
    expect(docToBotMarkdown({ type: "doc", content: [{ type: "paragraph" }] })).toBe("");
    expect(yjsStateToBotMarkdown(markdownToYjsState(""))).toBe("");
    const emptyDoc = new Y.Doc();
    try {
      expect(yDocToBotMarkdown(emptyDoc)).toBe("");
    } finally {
      emptyDoc.destroy();
    }
  });
});
