import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import { collectYDocBlockIds, ensureYDocBlockIds } from "./block-ids.ts";
import {
  COLLAB_BLOCK_NODE_TYPES,
  COLLAB_CALLOUT_VARIANTS,
  collectJsonBlockIds,
  ensureJsonBlockIds,
  getCollabProseMirrorSchema,
  markdownToProseMirrorJson,
  markdownToYjsState,
  proseMirrorJsonToMarkdown,
  stripBlockIds,
  yjsStateToMarkdown,
} from "./schema.ts";

describe("@sigo/collab/schema complete block set (SIGO-795)", () => {
  it("registers toggle, callout, and table nodes in the shared schema and COLLAB_BLOCK_NODE_TYPES", () => {
    const schema = getCollabProseMirrorSchema();
    for (const nodeName of [
      "toggle",
      "toggleSummary",
      "callout",
      "table",
      "tableRow",
      "tableHeader",
      "tableCell",
    ]) {
      expect(schema.nodes[nodeName], `expected node ${nodeName}`).toBeDefined();
    }

    expect(COLLAB_BLOCK_NODE_TYPES).toContain("toggle");
    expect(COLLAB_BLOCK_NODE_TYPES).toContain("callout");
    expect(COLLAB_BLOCK_NODE_TYPES).toContain("table");
  });

  it("assigns unique blockIds to toggle, callout, and table blocks in JSON and Y.Doc", () => {
    const markdown = [
      "> [!NOTE]",
      "> Roll back only with a second person on the call.",
      "",
      "<details>",
      "<summary>Why we roll back first</summary>",
      "",
      "Recovery is faster than debugging live.",
      "</details>",
      "",
      "| Area | Owner |",
      "| --- | --- |",
      "| Checkout | Mei |",
    ].join("\n");

    const parsed = markdownToProseMirrorJson(markdown);
    const withIds = ensureJsonBlockIds(parsed);
    const ids = collectJsonBlockIds(withIds);
    expect(ids.length).toBeGreaterThanOrEqual(3);
    expect(new Set(ids).size).toBe(ids.length);

    const topLevelTypes = (withIds.content ?? []).map((node) => node.type);
    expect(topLevelTypes).toEqual(["callout", "toggle", "table"]);
    for (const block of withIds.content ?? []) {
      expect(typeof block.attrs?.["blockId"]).toBe("string");
    }

    const ydoc = new Y.Doc();
    try {
      Y.applyUpdate(ydoc, markdownToYjsState(markdown));
      const yIds = collectYDocBlockIds(ydoc);
      expect(yIds.length).toBe(ids.length);
      expect(new Set(yIds).size).toBe(yIds.length);
      expect(ensureYDocBlockIds(ydoc)).toBeNull();
    } finally {
      ydoc.destroy();
    }
  });

  it("round-trips every block type losslessly through GFM markdown -> Yjs -> markdown", () => {
    const source = [
      "# Heading one",
      "",
      "## Heading two",
      "",
      "### Heading three",
      "",
      "Plain paragraph with **bold**, *italic*, ~~strike~~, `code`, and [link](https://sigo.sh).",
      "",
      "- Bullet one",
      "- Bullet two",
      "",
      "1. Step one",
      "2. Step two",
      "",
      "- [ ] Open task",
      "- [x] Done task",
      "",
      "<details>",
      "<summary>Why we roll back **before** investigating</summary>",
      "",
      "Because checkout outages compound every minute.",
      "",
      "- Restore the previous build",
      "- Capture logs afterward",
      "</details>",
      "",
      "> A rollback is a decision, not a failure.",
      "",
      "> [!NOTE]",
      "> Roll back only with a second person on the call.",
      "",
      "```bash",
      "./scripts/rollback.sh checkout --to previous",
      "```",
      "",
      "---",
      "",
      "![Checkout flow](https://cdn.sigo.sh/checkout.png)",
      "",
      "| Area | Owner | Channel |",
      "| --- | --- | --- |",
      "| **Checkout** | *Mei* | `payments` |",
      "| [Sandbox](https://sigo.sh) | Leen | payments-ops |",
    ].join("\n");

    const firstPass = yjsStateToMarkdown(markdownToYjsState(source));
    expect(firstPass).toContain("# Heading one");
    expect(firstPass).toContain("## Heading two");
    expect(firstPass).toContain("### Heading three");
    expect(firstPass).toContain(
      "<details>\n<summary>Why we roll back **before** investigating</summary>",
    );
    expect(firstPass).toContain("</details>");
    expect(firstPass).toContain("> A rollback is a decision, not a failure.");
    expect(firstPass).toContain("> [!NOTE]\n> Roll back only with a second person on the call.");
    expect(firstPass).toContain("```bash\n./scripts/rollback.sh checkout --to previous\n```");
    expect(firstPass).toContain("---");
    expect(firstPass).toContain("![Checkout flow](https://cdn.sigo.sh/checkout.png)");
    expect(firstPass).toContain("| **Checkout**");
    expect(firstPass).toContain("`payments`");
    expect(firstPass).toContain("[Sandbox](https://sigo.sh)");

    const secondPass = yjsStateToMarkdown(markdownToYjsState(firstPass));
    expect(secondPass).toBe(firstPass);

    const json1 = stripBlockIds(markdownToProseMirrorJson(firstPass));
    const json2 = stripBlockIds(markdownToProseMirrorJson(secondPass));
    expect(json2).toEqual(json1);
  });

  it("round-trips all five GitHub alert Callout variants and multi-paragraph callouts", () => {
    expect(COLLAB_CALLOUT_VARIANTS).toEqual(["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]);

    for (const variant of COLLAB_CALLOUT_VARIANTS) {
      const md = [
        `> [!${variant}]`,
        `> Primary ${variant.toLowerCase()} message.`,
        ">",
        "> Second paragraph inside callout.",
      ].join("\n");

      const json = markdownToProseMirrorJson(md);
      expect(json.content).toHaveLength(1);
      expect(json.content?.[0]?.type).toBe("callout");
      expect(json.content?.[0]?.attrs?.["variant"]).toBe(variant);

      const roundTripped = yjsStateToMarkdown(markdownToYjsState(md));
      expect(roundTripped).toBe(md);
    }
  });

  it("enforces inline-only table cells and rejects nested blocks or merged cells in schema", () => {
    const schema = getCollabProseMirrorSchema();

    // Valid inline-only cell (single paragraph with inline marks).
    const validTable = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Area" }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Checkout", marks: [{ type: "bold" }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(schema.nodes["tableCell"]?.spec.content).toBe("paragraph");
    expect(schema.nodes["tableHeader"]?.spec.content).toBe("paragraph");
    expect(() => schema.nodeFromJSON(validTable).check()).not.toThrow();

    // Nested bulletList inside a tableCell must be rejected by the schema.
    const nestedBlockInCell = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "bulletList",
                      content: [
                        {
                          type: "listItem",
                          content: [
                            { type: "paragraph", content: [{ type: "text", text: "Bad" }] },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(() => schema.nodeFromJSON(nestedBlockInCell).check()).toThrow(
      /Invalid content for node tableCell/,
    );

    // Multiple paragraphs inside a single tableCell must also be rejected.
    const multiParagraphInCell = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    { type: "paragraph", content: [{ type: "text", text: "One" }] },
                    { type: "paragraph", content: [{ type: "text", text: "Two" }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(() => schema.nodeFromJSON(multiParagraphInCell).check()).toThrow(
      /Invalid content for node tableCell/,
    );

    // Cell attributes always default to unmerged colspan=1, rowspan=1.
    const parsedTable = schema.nodeFromJSON(validTable);
    const headerCell = parsedTable.firstChild?.firstChild?.firstChild;
    expect(headerCell?.attrs["colspan"]).toBe(1);
    expect(headerCell?.attrs["rowspan"]).toBe(1);
    expect(proseMirrorJsonToMarkdown(validTable)).toMatch(/\|\s*Area\s*\|/);
    expect(proseMirrorJsonToMarkdown(validTable)).toContain("| **Checkout** |");
  });
});
