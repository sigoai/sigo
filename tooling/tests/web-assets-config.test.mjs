import assert from "node:assert/strict";

import { test } from "vitest";

import { stripJsonc, webAssetConfig } from "./web-assets-config.ts";

// When the test fixture serves Web artifacts, read the official site's wrangler.jsonc (SIGO-118 C6) instead of copying fallback rules.

test("夹具读到的回退规则就是官方站点的 SPA 回退", () => {
  assert.deepEqual(webAssetConfig(), { not_found_handling: "single-page-application" });
});

test("去注释时不动字符串里的 // 和 /*，并去掉结尾逗号", () => {
  const source = `{
    // 行注释
    "url": "https://example.com/a//b", /* 块注释 */
    "glob": "/*.js",
    "list": [1, 2,],
  }`;
  assert.deepEqual(JSON.parse(stripJsonc(source)), {
    url: "https://example.com/a//b",
    glob: "/*.js",
    list: [1, 2],
  });
});
