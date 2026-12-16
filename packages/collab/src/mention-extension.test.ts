import type { JSONContent } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import {
  COLLAB_MENTION_KINDS,
  deriveCollabBodyStats,
  extractMentionReferences,
  formatCollabMentionUrl,
  getCollabProseMirrorSchema,
  markdownToProseMirrorJson,
  markdownToYjsState,
  parseCollabMentionUrl,
  proseMirrorJsonToMarkdown,
  yjsStateToMarkdown,
} from "./schema.ts";

function findMentionNodes(node: JSONContent): JSONContent[] {
  const found: JSONContent[] = [];
  if (node.type === "mentionChip") found.push(node);
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      found.push(...findMentionNodes(child));
    }
  }
  return found;
}

describe("mentionChip extension and canonical Sigo GFM round-trip", () => {
  it("formats and parses canonical sigo:// mention URLs for each kind", () => {
    expect(COLLAB_MENTION_KINDS).toEqual(["member", "task", "document", "project", "explainer"]);
    for (const kind of COLLAB_MENTION_KINDS) {
      const id = `01941234-5678-7abc-8def-0123456789ab`;
      const url = formatCollabMentionUrl(kind, id);
      expect(url).toBe(`sigo://${kind}/${id}`);
      expect(parseCollabMentionUrl(url)).toEqual({ kind, targetId: id });
    }
    expect(parseCollabMentionUrl("https://sigo.sh/docs")).toBeNull();
    expect(parseCollabMentionUrl("sigo://unknown/123")).toBeNull();
    expect(parseCollabMentionUrl("sigo://document/")).toBeNull();
  });

  it("keeps an Explainer title out of shared Markdown, JSON, Yjs, and excerpts", () => {
    const title = "Sensitive circuit map";
    const id = "01941234-5678-7abc-8def-0123456789ab";
    const href = `sigo://explainer/${id}`;
    const canonical = `See [Private Explainer](${href}) beside [Runbook](sigo://document/doc-1).`;
    const markdown = canonical.replace("Private Explainer", title);

    expect(formatCollabMentionUrl("explainer", "entry/(one)")).toBe(
      "sigo://explainer/entry%2F%28one%29",
    );
    const parsed = markdownToProseMirrorJson(markdown);
    expect(findMentionNodes(parsed)[0]?.attrs).toEqual({
      conversionId: null,
      kind: "explainer",
      targetId: id,
      label: "",
    });
    expect(JSON.stringify(parsed)).not.toContain(title);
    expect(proseMirrorJsonToMarkdown(parsed)).toBe(canonical);
    const encoded = markdownToYjsState(markdown);
    expect(new TextDecoder().decode(encoded)).not.toContain(title);
    expect(yjsStateToMarkdown(encoded)).toBe(canonical);
    expect(extractMentionReferences(markdown)).toEqual([
      {
        targetKind: "explainer",
        targetId: id,
        label: "Private Explainer",
        excerpt: "See Private Explainer beside Runbook.",
      },
      {
        targetKind: "document",
        targetId: "doc-1",
        label: "Runbook",
        excerpt: "See Private Explainer beside Runbook.",
      },
    ]);
  });

  it("omits a stale Explainer label from rendered HTML attributes and exported Markdown", () => {
    const title = "Unannounced funding decision";
    const schema = getCollabProseMirrorSchema();
    const chip = schema.nodeFromJSON({
      type: "mentionChip",
      attrs: { kind: "explainer", targetId: "01941234-5678-7abc-8def-0123456789ab", label: title },
    });
    const html = JSON.stringify(DOMSerializer.fromSchema(schema).nodes["mentionChip"]?.(chip));
    expect(html).toContain("Private Explainer");
    expect(html).not.toContain(title);
    expect(
      proseMirrorJsonToMarkdown({
        type: "doc",
        content: [{ type: "paragraph", content: [chip.toJSON() as JSONContent] }],
      }),
    ).toBe("[Private Explainer](sigo://explainer/01941234-5678-7abc-8def-0123456789ab)");
  });

  it("round-trips all four mention chip kinds losslessly through GFM Markdown and Yjs", () => {
    const markdown = [
      "Owner: [@Mei](sigo://member/acc-1). Tracks [PAY-41 Safari pay button](sigo://task/task-41) in [Safari checkout](sigo://project/proj-9) and [Checkout runbook](sigo://document/doc-7).",
      "",
      "External [Sigo Docs](https://sigo.sh/docs) stay normal links.",
    ].join("\n");

    const parsed = markdownToProseMirrorJson(markdown);
    const chips = findMentionNodes(parsed);
    expect(chips).toHaveLength(4);
    expect(chips.map((chip) => chip.attrs)).toEqual([
      { conversionId: null, kind: "member", targetId: "acc-1", label: "Mei" },
      { conversionId: null, kind: "task", targetId: "task-41", label: "PAY-41 Safari pay button" },
      { conversionId: null, kind: "project", targetId: "proj-9", label: "Safari checkout" },
      { conversionId: null, kind: "document", targetId: "doc-7", label: "Checkout runbook" },
    ]);

    const serialized = proseMirrorJsonToMarkdown(parsed);
    expect(serialized).toBe(markdown);

    const yjsState = markdownToYjsState(markdown);
    expect(yjsStateToMarkdown(yjsState)).toBe(markdown);
  });

  it("supports mention chips inside headings, callouts, toggles, and inline-only table cells", () => {
    const markdown = [
      "## Review with [@Leen](sigo://member/acc-2)",
      "",
      "> [!NOTE]",
      "> Follow [Checkout runbook](sigo://document/doc-1) before deploy.",
      "",
      "<details>",
      "<summary>Details for [PAY-41 Safari pay button](sigo://task/task-41)</summary>",
      "",
      "Coordinate with [Safari checkout](sigo://project/proj-9).",
      "",
      "</details>",
      "",
      "| Area | Reference |",
      "| --- | --- |",
      "| Payments | [Refund policy](sigo://document/doc-2) |",
    ].join("\n");

    const parsed = markdownToProseMirrorJson(markdown);
    const chips = findMentionNodes(parsed);
    expect(chips.map((chip) => chip.attrs)).toEqual([
      { conversionId: null, kind: "member", targetId: "acc-2", label: "Leen" },
      { conversionId: null, kind: "document", targetId: "doc-1", label: "Checkout runbook" },
      { conversionId: null, kind: "task", targetId: "task-41", label: "PAY-41 Safari pay button" },
      { conversionId: null, kind: "project", targetId: "proj-9", label: "Safari checkout" },
      { conversionId: null, kind: "document", targetId: "doc-2", label: "Refund policy" },
    ]);

    const roundTripped = proseMirrorJsonToMarkdown(parsed);
    const reparsed = markdownToProseMirrorJson(roundTripped);
    expect(findMentionNodes(reparsed).map((chip) => chip.attrs)).toEqual(
      chips.map((chip) => chip.attrs),
    );
  });

  it("omits private conversion ownership from exported mention Markdown", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "mentionChip",
              attrs: {
                kind: "task",
                targetId: "task-41",
                label: "PAY-41",
                conversionId: "operation-1",
              },
            },
          ],
        },
      ],
    };
    const markdown = proseMirrorJsonToMarkdown(doc);
    expect(markdown).toBe("[PAY-41](sigo://task/task-41)");
    expect(findMentionNodes(markdownToProseMirrorJson(markdown)).map((chip) => chip.attrs)).toEqual(
      [{ conversionId: null, kind: "task", targetId: "task-41", label: "PAY-41" }],
    );
  });

  it("escapes and unescapes brackets in mention labels losslessly", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "See " },
            {
              type: "mentionChip",
              attrs: { kind: "document", targetId: "doc-brackets", label: "Spec [v2]" },
            },
            { type: "text", text: "." },
          ],
        },
      ],
    };
    const markdown = proseMirrorJsonToMarkdown(doc);
    expect(markdown).toBe("See [Spec \\[v2\\]](sigo://document/doc-brackets).");

    const reparsed = markdownToProseMirrorJson(markdown);
    expect(findMentionNodes(reparsed).map((chip) => chip.attrs)).toEqual([
      { conversionId: null, kind: "document", targetId: "doc-brackets", label: "Spec [v2]" },
    ]);
  });

  it("extractMentionReferences returns deduplicated references with clean one-line excerpts from JSON, Y.Doc, and Markdown", () => {
    const markdown = [
      "Steps are in [Checkout runbook](sigo://document/doc-1). Roll back first if pay stops.",
      "",
      "Owner: [@Mei](sigo://member/acc-1). Also check [Checkout runbook](sigo://document/doc-1) again.",
      "",
      "| Step | Link |",
      "| --- | --- |",
      "| Postmortem | [Incident log](sigo://document/doc-2) |",
    ].join("\n");

    const fromMarkdown = extractMentionReferences(markdown);
    expect(fromMarkdown).toEqual([
      {
        targetKind: "document",
        targetId: "doc-1",
        label: "Checkout runbook",
        excerpt: "Steps are in Checkout runbook. Roll back first if pay stops.",
      },
      {
        targetKind: "member",
        targetId: "acc-1",
        label: "Mei",
        excerpt: "Owner: @Mei. Also check Checkout runbook again.",
      },
      {
        targetKind: "document",
        targetId: "doc-2",
        label: "Incident log",
        excerpt: "Incident log",
      },
    ]);

    const json = markdownToProseMirrorJson(markdown);
    expect(extractMentionReferences(json)).toEqual(fromMarkdown);

    const state = markdownToYjsState(markdown);
    const ydoc = new Y.Doc();
    try {
      Y.applyUpdate(ydoc, state);
      expect(extractMentionReferences(ydoc)).toEqual(fromMarkdown);
      const stats = deriveCollabBodyStats(ydoc, markdown);
      expect(stats.plainText).toContain("Checkout runbook");
      expect(stats.plainText).toContain("@Mei");
      expect(stats.wordCount).toBeGreaterThan(10);
    } finally {
      ydoc.destroy();
    }
  });
});
