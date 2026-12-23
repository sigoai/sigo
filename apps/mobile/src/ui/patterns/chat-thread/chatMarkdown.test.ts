import { expect, test } from "vitest";

import { parseBotMarkdownBlocks } from "./botMarkdown.ts";
import { parseChatMarkdown } from "./chatMarkdown.ts";

test("reads the Markdown an agent answer is made of", () => {
  const source = [
    "## Result",
    "",
    "Merged **SIGO-22** into `main`, see",
    "[the notes](https://example.test/notes).",
    "",
    "- first",
    "- second *one*",
    "",
    "1. step",
    "",
    "```ts",
    "const a = 1;",
    "",
    "  return a;",
    "```",
    "",
    "| State | Body |",
    "| :--- | ---: |",
    "| Waiting | Options |",
    "",
    "> quoted",
    "",
    "---",
  ].join("\n");

  expect(parseChatMarkdown(source)).toEqual([
    { kind: "heading", inlines: [{ kind: "text", text: "Result" }] },
    {
      kind: "paragraph",
      inlines: [
        { kind: "text", text: "Merged " },
        { kind: "bold", text: "SIGO-22" },
        { kind: "text", text: " into " },
        { kind: "code", text: "main" },
        { kind: "text", text: ", see " },
        { kind: "link", text: "the notes", href: "https://example.test/notes" },
        { kind: "text", text: "." },
      ],
    },
    {
      kind: "list",
      items: [
        { marker: "•", depth: 0, inlines: [{ kind: "text", text: "first" }] },
        {
          marker: "•",
          depth: 0,
          inlines: [
            { kind: "text", text: "second " },
            { kind: "em", text: "one" },
          ],
        },
      ],
    },
    {
      kind: "list",
      items: [{ marker: "1.", depth: 0, inlines: [{ kind: "text", text: "step" }] }],
    },
    { kind: "code", language: "ts", text: "const a = 1;\n\n  return a;" },
    {
      kind: "table",
      header: [[{ kind: "text", text: "State" }], [{ kind: "text", text: "Body" }]],
      rows: [[[{ kind: "text", text: "Waiting" }], [{ kind: "text", text: "Options" }]]],
    },
    { kind: "quote", inlines: [{ kind: "text", text: "quoted" }] },
    { kind: "rule" },
  ]);
});

test("keeps an unclosed code fence and nested list items readable", () => {
  expect(parseChatMarkdown("- a\n  - b\n```\nopen")).toEqual([
    {
      kind: "list",
      items: [
        { marker: "•", depth: 0, inlines: [{ kind: "text", text: "a" }] },
        { marker: "•", depth: 1, inlines: [{ kind: "text", text: "b" }] },
      ],
    },
    { kind: "code", text: "open" },
  ]);
});

test("resolves Bot reference links and preserves nested emphasis and link safety", () => {
  const blocks = parseBotMarkdownBlocks(
    "**important *both*** [docs][ref] [bad][unsafe] ![cover][image] <img src=x>\n\n" +
      "[ref]: https://example.test/docs\n[unsafe]: javascript:alert(1)\n[image]: https://example.test/img",
  );
  expect(blocks.map(({ block }) => block)).toEqual([
    {
      kind: "paragraph",
      inlines: [
        { kind: "bold", text: "important " },
        { kind: "bold", italic: true, text: "both" },
        { kind: "text", text: " " },
        { kind: "link", text: "docs", href: "https://example.test/docs" },
        { kind: "text", text: " " },
        { kind: "text", text: "bad" },
        { kind: "text", text: " " },
        { kind: "text", text: "cover" },
        { kind: "text", text: " " },
      ],
    },
  ]);
});

test("keeps a web or mail address with its link and draws any other target as plain text", () => {
  const inlines = (source: string) => {
    const block = parseChatMarkdown(source)[0];
    return block?.kind === "paragraph" ? block.inlines : [];
  };
  expect(inlines('[docs](<https://example.test/a> "Docs")')).toEqual([
    { kind: "link", text: "docs", href: "https://example.test/a" },
  ]);
  expect(inlines("[mail](mailto:help@example.test)")).toEqual([
    { kind: "link", text: "mail", href: "mailto:help@example.test" },
  ]);
  expect(inlines("[main.ts](src/main.ts:12)")).toEqual([{ kind: "text", text: "main.ts" }]);
  expect(inlines("[run](javascript:alert)")).toEqual([{ kind: "text", text: "run" }]);
});
