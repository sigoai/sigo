import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { tokenCatalog } from "./catalog.ts";
import { validateDtcg } from "./dtcg-validate.ts";
import { dtcgShadow, renderDtcg, renderDtcgJson } from "./dtcg.ts";
import { MODES } from "./modes.ts";
import { renderTokenReference } from "./reference.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");

type Json = Record<string, Record<string, Record<string, { $value: unknown }>>>;

test("DTCG：生成的文档通过格式校验（类型齐全、别名可解析）", () => {
  assert.deepEqual(validateDtcg(renderDtcg()), []);
});

test("DTCG：六个 mode 组，整值引用写成同档别名，派生色落成 sRGB", () => {
  const doc = renderDtcg() as unknown as Json;
  assert.deepEqual(
    Object.keys(doc).filter((key) => !key.startsWith("$")),
    [...MODES],
  );
  // Expected values copied from tokens.test.ts key-slot board values and board: line-focus follows accent, web dark muted text #A1A1AA.
  assert.equal(doc["web-dark"]?.color?.["line-focus"]?.$value, "{web-dark.color.accent}");
  assert.deepEqual(doc["web-dark"]?.color?.["fg-muted"]?.$value, {
    colorSpace: "srgb",
    components: [0.6314, 0.6314, 0.6667],
    alpha: 1,
    hex: "#a1a1aa",
  });
  assert.equal(doc["web-dark"]?.color?.["surface-glass"], undefined, "iOS 专用槽不进 web 档");
  assert.ok(doc["ios-dark"]?.color?.["surface-glass"]);
});

test("DTCG：box-shadow 串拆成层，inset 与缺省长度按 CSS 语义", () => {
  assert.deepEqual(dtcgShadow("none"), []);
  const [inner, ring] = dtcgShadow("inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px #000000");
  assert.equal(inner?.inset, true);
  assert.deepEqual(inner?.offsetY, { value: 1, unit: "px" });
  assert.equal(inner?.color.alpha, 0.05);
  assert.deepEqual(ring?.spread, { value: 1, unit: "px" });
  assert.equal(ring?.inset, undefined);
  assert.deepEqual(dtcgShadow("0px 4px 16px rgba(0,0,0,0.4)")[0]?.spread, { value: 0, unit: "px" });
});

test("DTCG 校验：缺 $type、断链别名、类型不符的别名、成环、坏色值都报出路径", () => {
  const color = { colorSpace: "srgb", components: [0, 0, 0], alpha: 1, hex: "#000000" };
  const errors = validateDtcg({
    a: { $value: color },
    g: {
      $type: "color",
      ok: { $value: color },
      broken: { $value: "{g.nope}" },
      loop1: { $value: "{g.loop2}" },
      loop2: { $value: "{g.loop1}" },
      bad: { $value: { colorSpace: "srgb", components: [2, 0, 0] } },
      wrongType: { $value: "{s.lift}" },
    },
    s: { $type: "shadow", lift: { $value: [] } },
  });
  for (const path of ["a", "g.broken", "g.loop1", "g.loop2", "g.bad", "g.wrongType"]) {
    assert.ok(
      errors.some((error) => error.startsWith(`${path}：`)),
      `${path} 未报：${errors.join("\n")}`,
    );
  }
  assert.ok(!errors.some((error) => error.startsWith("g.ok：")));
});

test("提交的 DTCG JSON 与 token 源同步", () => {
  assert.equal(
    readFileSync(join(repo, "docs/design-system/tokens.dtcg.json"), "utf8"),
    renderDtcgJson(),
  );
});

test("token reference covers every semantic token with one row and an avoid note", () => {
  const markdown = renderTokenReference();
  assert.ok(markdown.startsWith("<!-- Generated file — do not edit by hand."));
  const rows = markdown.split("\n").filter((line) => line.startsWith("| `"));
  const entries = tokenCatalog();
  const named = rows.map((line) => /^\| `([\w-]+)`/.exec(line)?.[1]);
  assert.equal(rows.length, entries.length);
  assert.deepEqual(new Set(named), new Set(entries.map((entry) => entry.name)));
  assert.ok(entries.length > 80, `only ${entries.length} tokens`);
  for (const line of rows) {
    const cells = line.split(/(?<!\\)\|/).slice(1, -1);
    assert.equal(cells.length, 9, line);
    assert.ok((cells[8] ?? "").trim().length > 1, `missing avoid note: ${line}`);
  }
  assert.ok(markdown.includes("| `line-focus` | → `accent` |"));
});

test("提交的 token 参考与 token 源同步", () => {
  assert.equal(
    readFileSync(join(repo, "docs/design-system/tokens.md"), "utf8"),
    renderTokenReference(),
  );
});
