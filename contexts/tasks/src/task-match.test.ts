import { readFileSync } from "node:fs";

import { expect, it } from "vitest";
import { z } from "zod";

import { matchTask, parseTaskQuery, type TextRange } from "./contract.ts";
import { foldTaskText, isPlainText } from "./domain/task-match.ts";

/** The texts as they are shown, with what matched in brackets. */
const markedSchema = z.object({
  identifier: z.string().optional(),
  title: z.string().optional(),
  labels: z.array(z.string()).optional(),
  description: z.string().optional(),
});
const fixture = z
  .object({
    cases: z.array(
      z.object({
        name: z.string(),
        query: z.string(),
        task: z.object({
          identifier: z.string().nullable().default(null),
          title: z.string(),
          labels: z.array(z.string()).default([]),
          description: z.string().default(""),
        }),
        circle: z.enum(["primary", "description"]).nullable(),
        marked: markedSchema.optional(),
      }),
    ),
  })
  .parse(
    JSON.parse(readFileSync(new URL("../fixtures/match-tasks.json", import.meta.url), "utf8")),
  );

function mark(text: string, ranges: readonly TextRange[]): string {
  let marked = "";
  let from = 0;
  for (const { start, end } of ranges) {
    marked += `${text.slice(from, start)}[${text.slice(start, end)}]`;
    from = end;
  }
  return marked + text.slice(from);
}

it.each(fixture.cases)("$name", ({ query, task, circle, marked = {} }) => {
  const parsed = parseTaskQuery(query);
  if (!parsed) throw new Error("The query has no words.");
  const labels = task.labels.map((name, index) => ({ id: String(index), name }));
  const match = matchTask(
    parsed,
    {
      identifier: task.identifier,
      number: null,
      title: task.title,
      descriptionMarkdown: task.description,
    },
    labels,
  );
  const rangesOf = (id: string) =>
    match?.labels.find(({ labelId }) => labelId === id)?.ranges ?? [];
  const { identifier = [], title = [], description = null } = match ?? {};
  expect({
    circle: match && (description ? "description" : "primary"),
    identifier: mark(task.identifier ?? "", identifier),
    title: mark(task.title, title),
    labels: labels.map(({ id, name }) => mark(name, rangesOf(id))),
    description: description && mark(description.snippet, description.ranges),
  }).toEqual({
    circle,
    identifier: marked.identifier ?? task.identifier ?? "",
    title: marked.title ?? task.title,
    labels: marked.labels ?? task.labels,
    description: marked.description ?? null,
  });
});

it("asks for nothing without a word", () => {
  expect(parseTaskQuery(" \u3000\t")).toBeNull();
});

it("finds a Task without an identifier by its number", () => {
  const query = parseTaskQuery("47");
  const match = query && matchTask(query, { identifier: null, number: 1475, title: "New" }, []);
  expect(match?.identifier).toEqual([{ start: 1, end: 3 }]);
});

it("does not split a character where a description is cut", () => {
  const query = parseTaskQuery("needle");
  const description = `${"\u{1f680}".repeat(40)} needle ${"e\u0301".repeat(60)}`;
  const match =
    query &&
    matchTask(
      query,
      { identifier: null, number: null, title: "", descriptionMarkdown: description },
      [],
    );
  const [range] = match?.description?.ranges ?? [];
  const snippet = match?.description?.snippet ?? "";
  expect(snippet.slice(range?.start, range?.end)).toBe("needle");
  expect(snippet).toBe(`...${"\u{1f680}".repeat(13)} needle ${"e\u0301".repeat(31)}...`);
});

it("marks the same character wherever one that changes stands before it", () => {
  // Every character that folding changes, after a letter that could join it, in front of the word.
  const query = parseTaskQuery("needle");
  const wrong: string[] = [];
  for (let code = 0xa0; code < 0x30000; code += 1) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const before = `a\u30ab\u1100\u1161${String.fromCodePoint(code)}`;
    if (foldTaskText(before) === before) continue;
    const match =
      query && matchTask(query, { identifier: null, number: null, title: `${before} needle` }, []);
    const [range] = match?.title ?? [];
    if (range?.start !== before.length + 1 || range.end !== before.length + 7)
      wrong.push(code.toString(16));
  }
  expect(wrong).toEqual([]);
});

it("searches as it is only text that folding hardly changes", () => {
  const hardlyChanged = (text: string) =>
    text
      .replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase())
      .replaceAll(/[\uff01-\uff20\uff3b-\uff40\uff5b-\uff5e]/g, (mark) =>
        String.fromCharCode(mark.charCodeAt(0) - 0xfee0),
      )
      .replaceAll(/[\u00a0\u3000]/g, " ")
      .replaceAll("\u2026", "...");
  const wrong: string[] = [];
  for (let code = 0; code < 0x110000; code += 1) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    // After a letter and a syllable, which it must not join.
    const text = `e\uac00${String.fromCodePoint(code)}`;
    if (isPlainText(text) && hardlyChanged(text) !== foldTaskText(text))
      wrong.push(code.toString(16));
  }
  expect(wrong).toEqual([]);
});

it("finds in a description exactly what its folded form holds", () => {
  const texts = [
    "Docs: see \uff08CLI\uff0emd\uff09\uff0c then [a] (b) $1 ^x* \\d \u2026 \uff13",
    "\u56fe\u7247 \ud83d\ude80\ud83c\udf89 Upload-now! Caf\u00c9 \u041f\u0420\u0418\u0432\u0435\u0442 \ufb01x",
  ];
  expect(texts.map(isPlainText)).toEqual([true, false]);
  const words =
    "(cli.md), [a] $1 ^x* \\d \\w . ... 3 c.i \u56fe\u7247 \ud83d\ude80 \ud83c\udf89 LOAD-NOW! \uff08cli caf\u00e9 cafe \u043f\u0440\u0438\u0432\u0435\u0442 fix".split(
      " ",
    );
  const answers = texts.flatMap((descriptionMarkdown) =>
    words.map((word) => {
      const query = parseTaskQuery(word);
      const task = { identifier: null, number: null, title: "", descriptionMarkdown };
      return {
        word,
        found: query !== null && matchTask(query, task, []) !== null,
        expected: foldTaskText(descriptionMarkdown).includes(foldTaskText(word)),
      };
    }),
  );
  expect(answers.filter(({ found, expected }) => found !== expected)).toEqual([]);
  expect(answers.filter(({ expected }) => expected).length).toBeGreaterThan(12);
});
