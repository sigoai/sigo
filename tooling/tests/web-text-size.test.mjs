import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { test } from "vitest";

import {
  stylesheetTextSizeViolations,
  textSizeClassViolation,
  textSizeStyleViolation,
  webTextSizeScope,
} from "../web-text-size-rule.mjs";

const root = resolve(import.meta.dirname, "../..");
const messages = (css) => stylesheetTextSizeViolations(css).map(({ message }) => message);

test("classes take text sizes from tokens", () => {
  for (const text of [
    "m-0 text-[17px] font-semibold",
    "sm:text-[1.25rem]",
    "[&_h2]:text-[0.9em]",
    "!leading-[22px]",
    "text-label leading-[18px]",
    "text-[length:13px]",
    "[font-size:13px]",
    "[&_svg]:[line-height:20px]",
    "text-sm",
    "md:text-2xl font-medium",
  ])
    assert.ok(textSizeClassViolation(text), text);
  for (const text of [
    "text-body leading-4.5 text-fg",
    "!text-label",
    "leading-none",
    "text-[color:var(--fg)]",
    "[font:inherit]",
    "text-left text-balance",
    "h-[34px] w-80 max-w-[calc(100vw-2rem)]",
    "ring-1.5",
    42,
    null,
  ])
    assert.equal(textSizeClassViolation(text), null, String(text));
});

test("nothing corrects a root that is not 16px", () => {
  for (const text of [
    "w-[21.333333rem]",
    "calc(var(--text-label) * 16 / 15)",
    "h-[calc(2rem*15/16)]",
  ])
    assert.ok(textSizeClassViolation(text), text);
  for (const text of [
    "w-[0.3125rem]",
    "grid-cols-[4.875rem_1fr]",
    "min-[68rem]:flex",
    "aspect-16/9",
    "bg-x/15",
  ])
    assert.equal(textSizeClassViolation(text), null, text);
});

test("style objects take text sizes from tokens", () => {
  assert.ok(textSizeStyleViolation("fontSize", 13));
  assert.ok(textSizeStyleViolation("fontSize", "0.8rem"));
  assert.ok(textSizeStyleViolation("lineHeight", "18px"));
  assert.equal(textSizeStyleViolation("lineHeight", 1.5), null);
  assert.equal(textSizeStyleViolation("fontSize", "var(--text-body)"), null);
  assert.equal(textSizeStyleViolation("width", 13), null);
});

test("stylesheets take text sizes from tokens, and only the root is 100%", () => {
  assert.deepEqual(
    messages(`
      :root { font-size: 100%; }
      .a { font-size: var(--text-body); line-height: var(--text-body--line-height); }
      .b { font: inherit; line-height: 1.375rem; --text-body--line-height: 1.25rem; }
      /* font-size: 13px; calc(1px * 16 / 15) */
      .c { font-size: inherit; line-height: 1.5; font-family: var(--font-sans); }
    `),
    [],
  );
  const wrong = stylesheetTextSizeViolations(
    [
      ":root { font: 15px/1.5 system-ui; }",
      ":root { font-size: 16px; }",
      ".a { font-size: 100%; }",
      ".b { font-size: 0.85rem; }",
      ".c { line-height: 18px; }",
      ".d { --text-body: 14px; }",
      ".e { width: calc(1rem * 16 / 15); }",
      "@media print { .f { font-size: 12.5px; } }",
    ].join("\n"),
  );
  assert.deepEqual(
    wrong.map(({ line }) => line).toSorted((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
});

test("the rule covers the Web app without its tests", () => {
  const covers = (path) => webTextSizeScope(root, resolve(root, path));
  assert.ok(covers("apps/web/src/ui/button.tsx"));
  assert.ok(covers("apps/web/src/features/tasks/task-list-row.tsx"));
  assert.ok(!covers("apps/web/src/ui/button.test.tsx"));
  assert.ok(!covers("apps/desktop/src/ui/Button.tsx"));
});

test("the stylesheets of the Web app hold no raw text size", () => {
  const files = globSync("apps/web/src/**/*.css", { cwd: root });
  assert.ok(files.length > 5);
  const found = files.flatMap((file) =>
    stylesheetTextSizeViolations(readFileSync(resolve(root, file), "utf8")).map(
      ({ line, message }) => `${file}:${line} ${message}`,
    ),
  );
  assert.deepEqual(found, []);
  assert.match(
    readFileSync(resolve(root, "apps/web/src/styles.css"), "utf8"),
    /:root \{[^}]*font-size: 100%;/,
  );
});
