import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { expect, test } from "vitest";

import {
  readChatMarkdown,
  updateChatMarkdown,
  type ChatBlock,
  type ChatInline,
  type ChatMarkdownPiece,
} from "./chatMarkdown.ts";

const read = (source: string): ChatBlock[] =>
  readChatMarkdown(source).flatMap(({ blocks }) => blocks);

const inlinesOf = (source: string): readonly ChatInline[] => {
  const [block] = read(source);
  return block && "inlines" in block ? block.inlines : [];
};

const ANSWER = [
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

test("reads the Markdown an answer is made of", () => {
  expect(read(ANSWER)).toEqual([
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
  expect(read("- a\n  - b\n```\nopen")).toEqual([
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

test("keeps the code under a step and what a quote holds", () => {
  expect(read("1. install\n\n   ```sh\n   pnpm i\n   ```\n2. run")).toEqual([
    {
      kind: "list",
      items: [{ marker: "1.", depth: 0, inlines: [{ kind: "text", text: "install" }] }],
    },
    { kind: "code", language: "sh", text: "pnpm i" },
    { kind: "list", items: [{ marker: "2.", depth: 0, inlines: [{ kind: "text", text: "run" }] }] },
  ]);
  expect(read("> see\n>\n> - one\n>\n> ```\n> a()\n> ```")).toEqual([
    {
      kind: "quote",
      inlines: [
        { kind: "text", text: "see" },
        { kind: "text", text: "\n" },
        { kind: "text", text: "• " },
        { kind: "text", text: "one" },
      ],
    },
    { kind: "code", text: "a()" },
  ]);
});

test("reads tasks, struck words, bare addresses and Chinese bold", () => {
  expect(read("- [x] done\n- [ ] not")).toEqual([
    {
      kind: "list",
      items: [
        { marker: "•", depth: 0, checked: true, inlines: [{ kind: "text", text: "done" }] },
        { marker: "•", depth: 0, checked: false, inlines: [{ kind: "text", text: "not" }] },
      ],
    },
  ]);
  expect(inlinesOf("~~old~~ in 3~5 days, 7~9 at most")).toEqual([
    { kind: "text", text: "old", struck: true },
    { kind: "text", text: " in 3~5 days, 7~9 at most" },
  ]);
  expect(inlinesOf("见 https://example.test/api_v2_guide。")).toEqual([
    { kind: "text", text: "见 " },
    {
      kind: "link",
      text: "https://example.test/api_v2_guide",
      href: "https://example.test/api_v2_guide",
    },
    { kind: "text", text: "。" },
  ]);
  expect(inlinesOf("**涨幅：**5%")).toEqual([
    { kind: "bold", text: "涨幅：" },
    { kind: "text", text: "5%" },
  ]);
});

test("shows a type as written and drops tags that only shape text", () => {
  expect(inlinesOf("Vec<string>, <kbd>D</kbd> &lt;b&gt; one<br>two<!-- no -->")).toEqual([
    { kind: "text", text: "Vec<string>, D <b> one\ntwo" },
  ]);
  expect(read("<details><summary>More</summary>\n\nin\n\n</details>")).toEqual([
    { kind: "paragraph", inlines: [{ kind: "text", text: "More" }] },
    { kind: "paragraph", inlines: [{ kind: "text", text: "in" }] },
  ]);
});

test("resolves reference links, keeps nested emphasis and never loads a picture", () => {
  expect(
    read(
      "**important *both*** [docs][ref] [bad][unsafe] ![cover][image]\n\n" +
        "[ref]: https://example.test/docs\n[unsafe]: javascript:alert(1)\n[image]: https://example.test/img",
    ),
  ).toEqual([
    {
      kind: "paragraph",
      inlines: [
        { kind: "bold", text: "important " },
        { kind: "bold", italic: true, text: "both" },
        { kind: "text", text: " " },
        { kind: "link", text: "docs", href: "https://example.test/docs" },
        { kind: "text", text: " bad cover" },
      ],
    },
  ]);
});

test("keeps a web or mail address with its link and draws any other target as plain text", () => {
  expect(inlinesOf('[docs](<https://example.test/a> "Docs")')).toEqual([
    { kind: "link", text: "docs", href: "https://example.test/a" },
  ]);
  expect(inlinesOf("[mail](mailto:help@example.test)")).toEqual([
    { kind: "link", text: "mail", href: "mailto:help@example.test" },
  ]);
  expect(inlinesOf("[main.ts](src/main.ts:12)")).toEqual([{ kind: "text", text: "main.ts" }]);
  expect(inlinesOf("[run](javascript:alert(1))")).toEqual([{ kind: "text", text: "run" }]);
});

test("reads a growing answer as it reads the whole, and keeps what is settled", () => {
  let pieces: ChatMarkdownPiece[] = [];
  for (let end = 1; end < ANSWER.length; end += 3)
    pieces = updateChatMarkdown(ANSWER.slice(0, end), true, pieces);
  const last = updateChatMarkdown(ANSWER, false, pieces);
  expect(last).toEqual(readChatMarkdown(ANSWER));
  expect(last[0]).toBe(pieces[0]);
});

test("shows quotes and lists inside each other without end as written", () => {
  for (const source of ["> ".repeat(3000), "- ".repeat(3000)])
    expect(read(`${source}a`).length).toBeGreaterThan(0);
});

/** The words of a document with their look, however they are split: `b` bold, `i` italic, `c` code, `l` link. */
type Look = (words: string, look: string) => void;

function wordsOf(walk: (add: Look) => void): string[] {
  const runs: { look: string; words: string }[] = [];
  walk((words, look) => {
    const last = runs.at(-1);
    if (last?.look === look) last.words += words;
    else runs.push({ look, words });
  });
  return runs
    .map(({ look, words }) => `${look}:${words.replace(/\s+/g, "")}`)
    .filter((run) => !run.endsWith(":"));
}

const ours = (source: string) =>
  wordsOf((add) => {
    const line = (inlines: readonly ChatInline[]) => {
      for (const { kind, text, bold, italic } of inlines)
        add(
          text,
          (kind === "link" ? "l" : "") +
            (kind === "bold" || bold ? "b" : "") +
            (kind === "em" || italic ? "i" : "") +
            (kind === "code" ? "c" : ""),
        );
    };
    for (const block of read(source)) {
      if (block.kind === "code") add(block.text, "c");
      else if (block.kind === "list") for (const { inlines } of block.items) line(inlines);
      else if (block.kind === "table") [block.header, ...block.rows].flat().forEach(line);
      else if (block.kind !== "rule") line(block.inlines);
    }
  });

type Root = ReturnType<typeof fromMarkdown>;
type MarkdownNode = Root | Root["children"][number];

const commonMark = (source: string) =>
  wordsOf((add) => {
    const walk = (node: MarkdownNode, look: { l?: true; b?: true; i?: true }) => {
      const style = (look.l ? "l" : "") + (look.b ? "b" : "") + (look.i ? "i" : "");
      if (node.type === "text") add(node.value, style);
      else if (node.type === "inlineCode") add(node.value, look.l ? style : "c");
      else if (node.type === "code") add(node.value, "c");
      else if (node.type === "break") add(" ", style);
      else if ("children" in node)
        for (const child of node.children)
          walk(child, {
            ...look,
            ...(node.type === "link" && { l: true }),
            ...(node.type === "strong" && { b: true }),
            ...(node.type === "emphasis" && { i: true }),
          });
    };
    walk(
      fromMarkdown(source, { extensions: [gfmTable()], mdastExtensions: [gfmTableFromMarkdown()] }),
      {},
    );
  });

test.each([
  ANSWER,
  "***a** b* and **a *b** c* and *a **b***",
  "a*b*c a_b_c __init__ _x_ 2 * 3 * 4 ** no **",
  "`` a ` b `` and ` `` ` and `open",
  "\\*not\\* \\`no\\` a\\\nb",
  "[a *b*](https://a.test/x_(y)) [c] [[e](https://a.test)]",
  "Title\n===\n\nSub\n---\n\ntext\n***\n# A #\n#no",
  "- a\n\n  b\n- c\n\n      code\n\nafter",
  "1. a\n   - b\n     1. c\n2) d\n* e\n+ f",
  "3. three\n4. four\ntext\n2025. a year",
  "- a\n lazy\n> b\nlazy\n\n>c\n> > d",
  "~~~~md\n```\na\n```\n~~~~\n    indented\n\n    more\n",
  "| a | b |\n|---|:-:|\n| `x\\|y` | **z** |\n| one |\ntext\n\n| no | table |\n| - |",
  "-\tone\n\t- two\n\n\t  more",
  "- # heading\n- > quote\n- ```\n  code\n  ```\n- - deep",
])("reads %j as CommonMark does", (source) => {
  expect(ours(source)).toEqual(commonMark(source));
});
