import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { checkDesign } from "./check.ts";
import { WORD_CHECKS } from "./check/state-checks.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function problemsOf(template: string): string[] {
  const root = mkdtempSync(join(tmpdir(), "sigo-words-"));
  roots.push(root);
  mkdirSync(join(root, "docs/design"), { recursive: true });
  writeFileSync(join(root, "docs/design/DeskPage.dc.html"), `<x-dc>${template}</x-dc>`);
  writeFileSync(
    join(root, "docs/design/canvas.json"),
    JSON.stringify({ boards: { "DeskPage.dc.html": { title: "Desktop · Page" } } }),
  );
  return checkDesign(root, WORD_CHECKS).map(({ check, message }) => `${check}: ${message}`);
}

describe("plain-words", () => {
  test("a name of Sigo's own parts fails", () => {
    expect(problemsOf("<p>Terminals run in the core.</p>")).toEqual([
      "plain-words: DeskPage.dc.html (default.fixed.png) says “core” in “Terminals run in the core.”: say what it is to the person (rule W1), or mark text somebody else wrote with data-content",
    ]);
    expect(problemsOf("<p>Terminals keep running on this computer.</p>")).toEqual([]);
  });

  test("a word that only contains one passes", () => {
    expect(problemsOf("<p>Score, headline and relayed</p>")).toEqual([]);
  });

  test("a terminal, code and somebody else's page may say it", () => {
    expect(
      problemsOf(`<div style="font-family: var(--font-mono)"><p>git show HEAD</p></div>`),
    ).toEqual([]);
    expect(problemsOf("<p>Type <code>git show HEAD</code></p>")).toEqual([]);
    expect(problemsOf("<article data-content><p>The Relay cannot read it</p></article>")).toEqual(
      [],
    );
  });
});

describe("sample-data", () => {
  test("a name from before the sample world fails, in a terminal too", () => {
    expect(problemsOf("<p>home-mini</p>")).toEqual([
      "sample-data: DeskPage.dc.html (default.fixed.png) uses “home-mini”, which is not in the sample data: take the names from docs/design/rules/sample-data.md (rule W9)",
    ]);
    expect(problemsOf("<pre>Record as unverified, move to done</pre>")).toHaveLength(1);
    expect(problemsOf("<p>edgex-web</p>")).toHaveLength(1);
    expect(problemsOf("<p>Mac mini</p>")).toEqual([]);
  });
});

test("the rules page names every check", () => {
  const page = readFileSync(
    resolve(import.meta.dirname, "../../../docs/design/rules/words-and-marks.md"),
    "utf8",
  );
  for (const { name } of WORD_CHECKS) expect(page).toContain(`\`${name}\``);
});
