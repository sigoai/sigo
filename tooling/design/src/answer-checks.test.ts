import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { checkDesign } from "./check.ts";
import { ANSWER_RULES_PATH } from "./check/answer-checks.ts";
import { ANSWER_CHECKS } from "./check/state-checks.ts";

// Each case is one board in a temp directory, expanded by the real renderer.
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function problemsOf(template: string, extra: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "sigo-answer-"));
  roots.push(root);
  mkdirSync(join(root, "docs/design"), { recursive: true });
  const boards: Record<string, string> = { DeskCard: template, ...extra };
  for (const [name, content] of Object.entries(boards)) {
    writeFileSync(join(root, `docs/design/${name}.dc.html`), `<x-dc>${content}</x-dc>`);
  }
  writeFileSync(
    join(root, "docs/design/canvas.json"),
    JSON.stringify({
      boards: Object.fromEntries(
        Object.keys(boards).map((name) => [`${name}.dc.html`, { title: `Desktop · ${name}` }]),
      ),
    }),
  );
  return checkDesign(root, ANSWER_CHECKS).map(({ check, message }) => `${check}: ${message}`);
}

const button = (label: string, key = "") =>
  `<button type="button">${label}${key ? `<kbd>${key}</kbd>` : ""}</button>`;

describe("answer-whole-option", () => {
  const options = (style: string) =>
    `<div role="group" aria-label="Options"><button type="button"><span style="${style}">Wait for me</span></button></div>`;

  test("an option that wraps passes, one that is cut fails", () => {
    expect(problemsOf(options("overflow-wrap: anywhere"))).toEqual([]);
    expect(problemsOf(options("overflow: hidden; text-overflow: ellipsis"))).toEqual([
      "answer-whole-option: DeskCard.dc.html (default.fixed.png) cuts the option “Wait for me”: let it wrap (rule A2)",
    ]);
    expect(problemsOf(options("-webkit-line-clamp: 2"))).toHaveLength(1);
  });

  test("other text may still be cut", () => {
    expect(
      problemsOf(`<h2 style="text-overflow: ellipsis">Title</h2>${options("color: red")}`),
    ).toEqual([]);
  });
});

describe("answer-equal-options", () => {
  const option = (label: string, fill: string) =>
    `<button type="button" style="height: 32px; background: ${fill}">${label}</button>`;
  const options = (first: string) =>
    `<div role="group" aria-label="Options">${option("Yes", first)}${option("Wait", "var(--fill-regular)")}</div>`;

  test("options alike pass, a filled one fails", () => {
    expect(problemsOf(options("var(--fill-regular)"))).toEqual([]);
    expect(problemsOf(options("var(--fill-primary)"))).toEqual([
      "answer-equal-options: DeskCard.dc.html (default.fixed.png) makes the option “Yes” stand out from the others: give all options one background (rule A5)",
    ]);
  });

  test("a button Sigo names itself may be filled", () => {
    expect(
      problemsOf(
        `<div role="group" aria-label="Actions">${option("Join", "var(--fill-primary)")}${option("Decline", "transparent")}</div>`,
      ),
    ).toEqual([]);
  });
});

describe("answer-one-shortcut", () => {
  test("Command-Return on two cards fails, also when each comes from its own board", () => {
    expect(problemsOf(`<section>${button("Accept", "⌘⏎")}</section>`)).toEqual([]);
    const accept = `<section>${button("Accept", "⌘⏎")}</section>`;
    expect(
      problemsOf(`<dc-import name="DeskPart"></dc-import>${accept}`, {
        DeskPart: `<section>${button("Approve", "⌘⏎")}</section>`,
      }),
    ).toEqual([
      "answer-one-shortcut: DeskCard.dc.html (default.fixed.png) shows ⌘⏎ on “Approve” and “Accept”: only the card with the keyboard focus has it (rule A7)",
    ]);
  });
});

describe("answer-guardrail", () => {
  const card = (body: string) => `<main><article><h2>Guardrail</h2>${body}</article></main>`;
  const action = `<pre aria-label="Will run">psql -f 0312.sql</pre>`;

  test("the rule, the action and no number keys pass", () => {
    expect(problemsOf(card(`${action}${button("Approve", "⌘⏎")}${button("Decline")}`))).toEqual([]);
  });

  test("a number key fails", () => {
    expect(problemsOf(card(`${action}${button("Approve", "1")}`))).toEqual([
      "answer-guardrail: DeskCard.dc.html (default.fixed.png) gives the guardrail button “Approve1” a number key: approving takes a click or ⌘⏎ (rule A8)",
    ]);
  });

  test("approving without the action fails; a card that only opens passes", () => {
    expect(problemsOf(card(button("Approve")))).toEqual([
      "answer-guardrail: DeskCard.dc.html (default.fixed.png) lets a guardrail be approved without showing the action: add it under “Will run” (rule A8)",
    ]);
    expect(problemsOf(card(button("Open")))).toEqual([]);
  });

  test("a question beside a guardrail keeps its number keys", () => {
    const question = `<article><h2>Which browser?</h2>${button("Both", "1")}</article>`;
    expect(problemsOf(`<section>${question}${card(action)}</section>`)).toEqual([]);
  });
});

test("the rules page names every check", () => {
  const page = readFileSync(resolve(import.meta.dirname, "../../..", ANSWER_RULES_PATH), "utf8");
  for (const { name } of ANSWER_CHECKS) expect(page).toContain(`\`${name}\``);
});
